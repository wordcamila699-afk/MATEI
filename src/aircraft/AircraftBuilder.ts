import * as THREE from 'three';
import {AircraftSpecs, FlightTelemetry} from '../types.ts';
import {
  createCockpitScreen,
  drawCockpitMFD,
  drawCockpitPFD,
} from '../world/ProceduralTextures.ts';

export type CockpitAction = 'engine' | 'gear' | 'flaps' | 'lights' | 'brakes';

export interface AircraftModelRuntime {
  root: THREE.Group;
  specs: AircraftSpecs;
  propellers: THREE.Object3D[];
  turbineFans: THREE.Object3D[];
  gearGroups: THREE.Group[];
  aileronLeft: THREE.Object3D;
  aileronRight: THREE.Object3D;
  flapLeft: THREE.Object3D;
  flapRight: THREE.Object3D;
  elevator: THREE.Object3D;
  rudder: THREE.Object3D;
  strobeLight: THREE.Mesh;
  strobeMat: THREE.MeshBasicMaterial;
  landingSpot: THREE.SpotLight;
  landingLightCone: THREE.Mesh;
  cockpitGroup: THREE.Group;
  yokePivot: THREE.Group;
  throttleLeverPivot: THREE.Group;
  gearLeverPivot: THREE.Group;
  flapsLeverPivot: THREE.Group;
  cockpitButtons: {action: CockpitAction; mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial}[];
  pfdScreen: ReturnType<typeof createCockpitScreen>;
  mfdScreen: ReturnType<typeof createCockpitScreen>;
  updateVisuals: (
    dt: number,
    t: FlightTelemetry,
    pitchInput: number,
    rollInput: number,
    yawInput: number,
    destIcao: string
  ) => void;
  dispose: () => void;
}

function createBodyLiveryTexture(
  primaryHex: number,
  accentHex: number,
  romataCode: string,
  hasWindows: boolean
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  const primary = '#' + primaryHex.toString(16).padStart(6, '0');
  const accent = '#' + accentHex.toString(16).padStart(6, '0');

  ctx.fillStyle = primary;
  ctx.fillRect(0, 0, 1024, 512);

  // Belly darker grey-blue
  ctx.fillStyle = '#334155';
  ctx.fillRect(0, 340, 1024, 172);

  // ROMATA cheatline (blue + gold + red stripes)
  ctx.fillStyle = accent;
  ctx.fillRect(0, 275, 1024, 24);
  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 299, 1024, 9);
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(0, 308, 1024, 9);

  // Passenger windows
  if (hasWindows) {
    ctx.fillStyle = '#0f172a';
    for (let x = 220; x < 820; x += 28) {
      ctx.beginPath();
      ctx.roundRect(x, 224, 14, 22, 5);
      ctx.fill();
    }
  }

  // ROMATA brand text & registration
  ctx.fillStyle = accent;
  ctx.font = 'bold 42px sans-serif';
  ctx.fillText('ROMATA', 240, 195);
  ctx.font = 'bold 20px monospace';
  ctx.fillStyle = '#475569';
  ctx.fillText(romataCode, 820, 260);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function buildAircraftModel(
  specs: AircraftSpecs,
  isSoftwareGl: boolean
): AircraftModelRuntime {
  const root = new THREE.Group();
  const disposables: {dispose: () => void}[] = [];

  const isSmall = specs.id === 'cessna_r172';
  const isDhc = specs.id === 'dhc6_delta';
  const isCargo = specs.id === 'romata_c27';
  const is747 = specs.id === 'romata_r747';
  const is320 = specs.id === 'romata_r320';

  const scaleLen = isSmall ? 1.0 : isDhc ? 1.45 : isCargo ? 2.1 : is320 ? 2.35 : 3.0;
  const fuseRadius = isSmall ? 0.68 : isDhc ? 0.92 : isCargo ? 1.45 : is320 ? 1.38 : 1.95;
  const fuseLen = 7.4 * scaleLen;

  const liveryTex = createBodyLiveryTexture(
    specs.primaryColor,
    specs.accentColor,
    specs.romataCode,
    !isCargo
  );
  disposables.push(liveryTex);

  const fuseMat = new THREE.MeshStandardMaterial({
    map: liveryTex,
    roughness: 0.34,
    metalness: 0.18,
  });
  const wingMat = new THREE.MeshStandardMaterial({
    color: 0xdbe2ea,
    roughness: 0.42,
    metalness: 0.25,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: specs.accentColor,
    roughness: 0.32,
    metalness: 0.3,
  });
  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xfacc15,
    roughness: 0.3,
    metalness: 0.55,
  });
  const redMat = new THREE.MeshStandardMaterial({
    color: 0xdc2626,
    roughness: 0.35,
    metalness: 0.2,
  });
  const darkMetalMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.45,
    metalness: 0.78,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xd8dee6,
    roughness: 0.18,
    metalness: 0.92,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x111827,
    roughness: 0.88,
    metalness: 0.05,
  });
  const canopyMat = new THREE.MeshPhysicalMaterial({
    color: 0x1e3a5f,
    roughness: 0.08,
    metalness: 0.15,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    clearcoat: 1.0,
  });
  disposables.push(
    fuseMat,
    wingMat,
    accentMat,
    goldMat,
    redMat,
    darkMetalMat,
    chromeMat,
    tireMat,
    canopyMat
  );

  // 1. Fuselage (LatheGeometry profiled along -Z/+Z)
  const lathePts: THREE.Vector2[] = [];
  const halfL = fuseLen * 0.5;
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps; // 0 (nose) .. 1 (tail)
    const yProfile = THREE.MathUtils.lerp(-halfL, halfL, t);
    let r = fuseRadius;
    if (t < 0.22) {
      r = fuseRadius * Math.sin((t / 0.22) * (Math.PI / 2));
    } else if (t > 0.65) {
      const tt = (t - 0.65) / 0.35;
      r = fuseRadius * (1 - tt * 0.78);
    }
    lathePts.push(new THREE.Vector2(Math.max(0.02, r), yProfile));
  }
  const fuseGeo = new THREE.LatheGeometry(lathePts, 24);
  fuseGeo.rotateX(Math.PI / 2); // +Y lathe axis -> +Z (nose at -Z, tail at +Z)
  fuseGeo.rotateY(Math.PI / 2); // align UV seam cleanly
  const fuseMesh = new THREE.Mesh(fuseGeo, fuseMat);
  fuseMesh.castShadow = !isSoftwareGl;
  fuseMesh.receiveShadow = true;
  root.add(fuseMesh);
  disposables.push(fuseGeo);

  // 747 Upper Deck Hump
  if (is747) {
    const humpGeo = new THREE.CapsuleGeometry(fuseRadius * 0.62, 5.2, 8, 16);
    humpGeo.rotateX(Math.PI / 2);
    const hump = new THREE.Mesh(humpGeo, fuseMat);
    hump.position.set(0, fuseRadius * 0.65, -halfL * 0.42);
    hump.castShadow = !isSoftwareGl;
    root.add(hump);
    disposables.push(humpGeo);
  }

  // Windshield / Canopy Glass
  const canopyGeo = new THREE.SphereGeometry(
    fuseRadius * 0.76,
    18,
    12,
    0,
    Math.PI * 2,
    0,
    Math.PI * 0.52
  );
  canopyGeo.scale(0.95, 0.7, 1.55);
  const canopy = new THREE.Mesh(canopyGeo, canopyMat);
  canopy.position.set(
    0,
    is747 ? fuseRadius * 1.1 : fuseRadius * 0.55,
    -halfL * (isSmall ? 0.25 : 0.68)
  );
  root.add(canopy);
  disposables.push(canopyGeo);

  // 2. Main Wings (swept for jets, straight/high-wing for small/cargo)
  const wingY = isSmall || isDhc || isCargo ? fuseRadius * 0.68 : -fuseRadius * 0.18;
  const wingZ = isSmall ? -0.4 : -halfL * 0.06;
  const halfSpan = specs.wingSpan * 0.5;
  const rootChord = fuseLen * (isSmall ? 0.22 : 0.24);
  const tipChord = rootChord * (is320 || is747 ? 0.34 : 0.58);
  const sweep = is320 || is747 ? halfSpan * 0.42 : halfSpan * 0.06;

  function buildWingSide(side: -1 | 1) {
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, -rootChord * 0.5);
    wingShape.lineTo(side * halfSpan, -tipChord * 0.5 + sweep);
    wingShape.lineTo(side * halfSpan, tipChord * 0.5 + sweep);
    wingShape.lineTo(0, rootChord * 0.5);
    wingShape.closePath();

    const wingGeo = new THREE.ExtrudeGeometry(wingShape, {
      depth: 0.14 * scaleLen,
      bevelEnabled: true,
      bevelThickness: 0.04 * scaleLen,
      bevelSize: 0.05,
      bevelSegments: 2,
    });
    wingGeo.rotateX(Math.PI / 2);
    const wingMesh = new THREE.Mesh(wingGeo, wingMat);
    wingMesh.position.set(0, wingY, wingZ);
    if (!isSmall && !isCargo) {
      wingMesh.rotation.z = side * 0.045; // dihedral
    }
    wingMesh.castShadow = !isSoftwareGl;
    wingMesh.receiveShadow = true;
    root.add(wingMesh);
    disposables.push(wingGeo);

    // Wingtip Winglet (on jets/DHC)
    if (is320 || is747 || isDhc) {
      const tipGeo = new THREE.BoxGeometry(0.12, 0.85 * scaleLen * 0.55, tipChord * 0.9);
      const tip = new THREE.Mesh(tipGeo, accentMat);
      tip.position.set(
        side * halfSpan,
        wingY + (is320 || is747 ? 0.55 : 0.3),
        wingZ + sweep
      );
      tip.rotation.z = -side * 0.22;
      root.add(tip);
      disposables.push(tipGeo);
    }

    // Animated Aileron + Flap
    const ailGeo = new THREE.BoxGeometry(halfSpan * 0.35, 0.08 * scaleLen, rootChord * 0.22);
    const aileron = new THREE.Mesh(ailGeo, accentMat);
    aileron.position.set(
      side * halfSpan * 0.72,
      wingY - 0.04,
      wingZ + sweep * 0.7 + rootChord * 0.36
    );
    root.add(aileron);

    const flapGeo = new THREE.BoxGeometry(halfSpan * 0.36, 0.08 * scaleLen, rootChord * 0.24);
    const flap = new THREE.Mesh(flapGeo, darkMetalMat);
    flap.position.set(
      side * halfSpan * 0.32,
      wingY - 0.05,
      wingZ + sweep * 0.25 + rootChord * 0.44
    );
    root.add(flap);
    disposables.push(ailGeo, flapGeo);

    return {aileron, flap};
  }

  const leftWingCtrl = buildWingSide(-1);
  const rightWingCtrl = buildWingSide(1);

  // 3. Tail Empennage (Vertical Fin + ROMATA tricolor + Rudder + Horizontal Stabilizer + Elevator)
  const tailZ = halfL * 0.84;
  const finH = fuseRadius * (is747 ? 2.8 : 2.35);
  const finGeo = new THREE.BoxGeometry(0.14 * scaleLen, finH, rootChord * 0.78);
  const fin = new THREE.Mesh(finGeo, accentMat);
  fin.position.set(0, fuseRadius * 0.35 + finH * 0.45, tailZ);
  fin.rotation.x = -0.32;
  fin.castShadow = !isSoftwareGl;
  root.add(fin);

  // Tricolor accent stripes on vertical tail
  const stripeH = finH * 0.22;
  const goldStripe = new THREE.Mesh(
    new THREE.BoxGeometry(0.16 * scaleLen, stripeH, rootChord * 0.72),
    goldMat
  );
  goldStripe.position.set(0, fuseRadius * 0.35 + finH * 0.55, tailZ + 0.05);
  goldStripe.rotation.x = -0.32;
  const redStripe = new THREE.Mesh(
    new THREE.BoxGeometry(0.16 * scaleLen, stripeH, rootChord * 0.68),
    redMat
  );
  redStripe.position.set(0, fuseRadius * 0.35 + finH * 0.75, tailZ + 0.14);
  redStripe.rotation.x = -0.32;
  root.add(goldStripe, redStripe);
  disposables.push(finGeo);

  const rudderGeo = new THREE.BoxGeometry(0.12 * scaleLen, finH * 0.85, rootChord * 0.28);
  const rudder = new THREE.Mesh(rudderGeo, wingMat);
  rudder.position.set(0, fuseRadius * 0.35 + finH * 0.48, tailZ + rootChord * 0.44);
  rudder.rotation.x = -0.25;
  root.add(rudder);
  disposables.push(rudderGeo);

  const hStabSpan = specs.wingSpan * 0.34;
  const hStabGeo = new THREE.BoxGeometry(hStabSpan, 0.1 * scaleLen, rootChord * 0.45);
  const hStab = new THREE.Mesh(hStabGeo, wingMat);
  hStab.position.set(
    0,
    isCargo ? fuseRadius * 0.5 + finH * 0.85 : fuseRadius * 0.25,
    tailZ + 0.1
  );
  root.add(hStab);

  const elevGeo = new THREE.BoxGeometry(hStabSpan * 0.92, 0.08 * scaleLen, rootChord * 0.18);
  const elevator = new THREE.Mesh(elevGeo, accentMat);
  elevator.position.set(0, hStab.position.y, tailZ + rootChord * 0.32);
  root.add(elevator);
  disposables.push(hStabGeo, elevGeo);

  // 4. Engines (Propellers or Jet Nacelles)
  const propellers: THREE.Object3D[] = [];
  const turbineFans: THREE.Object3D[] = [];

  const createPropeller = (x: number, y: number, z: number, radius: number) => {
    const pGroup = new THREE.Group();
    pGroup.position.set(x, y, z);
    const spinner = new THREE.Mesh(
      new THREE.ConeGeometry(radius * 0.18, radius * 0.45, 12),
      chromeMat
    );
    spinner.rotation.x = -Math.PI / 2;
    pGroup.add(spinner);

    const bladeGeo = new THREE.BoxGeometry(radius * 2, radius * 0.14, 0.04);
    const blade1 = new THREE.Mesh(bladeGeo, darkMetalMat);
    const blade2 = new THREE.Mesh(bladeGeo, darkMetalMat);
    blade2.rotation.z = Math.PI / 2;
    pGroup.add(blade1, blade2);

    // Subtle motion disc when spinning fast
    const discGeo = new THREE.CircleGeometry(radius, 24);
    const discMat = new THREE.MeshBasicMaterial({
      color: 0xdbeafe,
      transparent: true,
      opacity: 0.18,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const disc = new THREE.Mesh(discGeo, discMat);
    pGroup.add(disc);
    disposables.push(bladeGeo, discGeo, discMat);

    root.add(pGroup);
    propellers.push(pGroup);
  };

  const createJetPod = (x: number, y: number, z: number, r: number, len: number) => {
    const pod = new THREE.Group();
    pod.position.set(x, y, z);
    const cowlingGeo = new THREE.CylinderGeometry(r, r * 0.85, len, 18, 1, true);
    cowlingGeo.rotateX(Math.PI / 2);
    const cowling = new THREE.Mesh(cowlingGeo, chromeMat);
    const pylon = new THREE.Mesh(
      new THREE.BoxGeometry(r * 0.38, r * 0.9, len * 0.55),
      wingMat
    );
    pylon.position.y = r * 0.9;

    const fanGroup = new THREE.Group();
    fanGroup.position.z = -len * 0.42;
    const fanHub = new THREE.Mesh(new THREE.ConeGeometry(r * 0.35, r * 0.6, 12), darkMetalMat);
    fanHub.rotation.x = -Math.PI / 2;
    fanGroup.add(fanHub);
    for (let b = 0; b < 6; b++) {
      const blade = new THREE.Mesh(
        new THREE.BoxGeometry(r * 1.65, r * 0.18, 0.04),
        darkMetalMat
      );
      blade.rotation.z = (b / 6) * Math.PI;
      fanGroup.add(blade);
    }
    pod.add(cowling, pylon, fanGroup);
    root.add(pod);
    turbineFans.push(fanGroup);
    disposables.push(cowlingGeo);
  };

  if (specs.engineType === 'prop') {
    createPropeller(0, 0, -halfL - 0.15, 0.92);
  } else if (specs.engineType === 'turboprop') {
    const engX = halfSpan * 0.32;
    const engY = wingY - 0.28;
    const engZ = wingZ - rootChord * 0.35;
    for (const side of [-1, 1]) {
      const nac = new THREE.Mesh(
        new THREE.CylinderGeometry(0.38 * scaleLen * 0.5, 0.42 * scaleLen * 0.5, 2.2, 12),
        accentMat
      );
      nac.rotation.x = Math.PI / 2;
      nac.position.set(side * engX, engY, engZ + 0.8);
      root.add(nac);
      createPropeller(side * engX, engY, engZ - 0.35, isCargo ? 1.45 : 1.05);
    }
  } else if (specs.engineType === 'jet') {
    for (const side of [-1, 1]) {
      createJetPod(side * halfSpan * 0.34, wingY - 0.72, wingZ - 0.6, 0.68, 2.9);
    }
  } else {
    // Quad-jet (747)
    for (const side of [-1, 1]) {
      createJetPod(side * halfSpan * 0.32, wingY - 0.85, wingZ - 0.8, 0.82, 3.4);
      createJetPod(side * halfSpan * 0.58, wingY - 0.65, wingZ + 1.2, 0.74, 3.1);
    }
  }

  // 5. Retractable Landing Gear (Nose + Left/Right Main)
  const gearGroups: THREE.Group[] = [];
  const wheelRadius = isSmall ? 0.22 : isDhc ? 0.3 : 0.46;
  const strutLen = specs.gearHeight - wheelRadius;

  const createGearLeg = (x: number, yAttach: number, z: number, dualWheel: boolean) => {
    const gGroup = new THREE.Group();
    gGroup.position.set(x, yAttach, z);
    const actualLen = yAttach + specs.gearHeight - wheelRadius;
    const strut = new THREE.Mesh(
      new THREE.CylinderGeometry(wheelRadius * 0.22, wheelRadius * 0.18, actualLen, 8),
      chromeMat
    );
    strut.position.y = -actualLen * 0.5;
    gGroup.add(strut);

    const wGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, wheelRadius * 0.55, 16);
    wGeo.rotateZ(Math.PI / 2);
    if (dualWheel) {
      const w1 = new THREE.Mesh(wGeo, tireMat);
      w1.position.set(-wheelRadius * 0.45, -actualLen, 0);
      const w2 = new THREE.Mesh(wGeo, tireMat);
      w2.position.set(wheelRadius * 0.45, -actualLen, 0);
      gGroup.add(w1, w2);
    } else {
      const w = new THREE.Mesh(wGeo, tireMat);
      w.position.set(0, -actualLen, 0);
      gGroup.add(w);
    }
    disposables.push(wGeo);
    root.add(gGroup);
    gearGroups.push(gGroup);
  };

  createGearLeg(0, -fuseRadius * 0.55, -halfL * 0.62, !isSmall);
  const mainX = isSmall ? 1.15 : halfSpan * 0.18;
  createGearLeg(-mainX, -fuseRadius * 0.5, wingZ + 0.4, !isSmall && !isDhc);
  createGearLeg(mainX, -fuseRadius * 0.5, wingZ + 0.4, !isSmall && !isDhc);
  void strutLen;

  // 6. Navigation, Strobe & Landing Lights
  const navGeo = new THREE.SphereGeometry(0.14, 8, 6);
  const navRed = new THREE.Mesh(navGeo, new THREE.MeshBasicMaterial({color: 0xff2222}));
  navRed.position.set(-halfSpan, wingY, wingZ + sweep);
  const navGreen = new THREE.Mesh(navGeo, new THREE.MeshBasicMaterial({color: 0x22ff44}));
  navGreen.position.set(halfSpan, wingY, wingZ + sweep);
  const strobeMat = new THREE.MeshBasicMaterial({color: 0xffffff});
  const strobeLight = new THREE.Mesh(navGeo, strobeMat);
  strobeLight.position.set(0, fuseRadius * 0.4 + finH, tailZ + 0.2);
  root.add(navRed, navGreen, strobeLight);
  disposables.push(navGeo, strobeMat);

  const landingSpot = new THREE.SpotLight(0xfff7dc, 0, 260, Math.PI / 5, 0.45, 1.2);
  landingSpot.position.set(0, -fuseRadius * 0.5, -halfL * 0.72);
  landingSpot.target.position.set(0, -8, -halfL - 65);
  root.add(landingSpot, landingSpot.target);

  const coneGeo = new THREE.ConeGeometry(5.5, 42, 16, 1, true);
  coneGeo.rotateX(Math.PI / 2);
  coneGeo.translate(0, 0, -21);
  const coneMat = new THREE.MeshBasicMaterial({
    color: 0xfff3c4,
    transparent: true,
    opacity: 0.12,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const landingLightCone = new THREE.Mesh(coneGeo, coneMat);
  landingLightCone.position.copy(landingSpot.position);
  landingLightCone.rotation.x = -0.1;
  landingLightCone.visible = false;
  root.add(landingLightCone);
  disposables.push(coneGeo, coneMat);

  // 7. Interactive 3D Cockpit Interior (visible when CameraMode === 'cockpit')
  const cockpitGroup = new THREE.Group();
  const [ex, ey, ez] = specs.cockpitEyeOffset;
  cockpitGroup.position.set(0, ey - 0.36, ez - 0.72);

  const dashMat = new THREE.MeshStandardMaterial({
    color: 0x111827,
    roughness: 0.78,
    metalness: 0.25,
  });
  const dashBody = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.36, 0.44), dashMat);
  dashBody.position.set(0, 0.08, 0);
  const glareShield = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.06, 0.54), dashMat);
  glareShield.position.set(0, 0.27, -0.02);
  cockpitGroup.add(dashBody, glareShield);

  // Center Console Pedestal
  const pedestal = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.35, 0.56), dashMat);
  pedestal.position.set(0, -0.14, 0.22);
  cockpitGroup.add(pedestal);

  // Live PFD & MFD Screens
  const pfdScreen = createCockpitScreen(512, 384);
  const pfdMat = new THREE.MeshBasicMaterial({map: pfdScreen.texture});
  const pfdMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.23), pfdMat);
  pfdMesh.position.set(ex + 0.04, 0.12, 0.225);
  pfdMesh.rotation.x = -0.14;

  const mfdScreen = createCockpitScreen(512, 384);
  const mfdMat = new THREE.MeshBasicMaterial({map: mfdScreen.texture});
  const mfdMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.22), mfdMat);
  mfdMesh.position.set(ex + 0.42, 0.12, 0.225);
  mfdMesh.rotation.x = -0.14;
  cockpitGroup.add(pfdMesh, mfdMesh);
  disposables.push(dashMat, pfdScreen.texture, pfdMat, mfdScreen.texture, mfdMat);

  // Animated Yoke
  const yokePivot = new THREE.Group();
  yokePivot.position.set(ex, -0.06, 0.36);
  const column = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.028, 0.24, 10), darkMetalMat);
  column.rotation.x = Math.PI / 2.2;
  const yokeBar = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.018, 8, 18, Math.PI * 1.25), darkMetalMat);
  yokeBar.rotation.z = -Math.PI * 0.125;
  yokeBar.position.set(0, 0.05, 0.1);
  yokePivot.add(column, yokeBar);
  cockpitGroup.add(yokePivot);

  // Animated Throttle Lever
  const throttleLeverPivot = new THREE.Group();
  throttleLeverPivot.position.set(-0.04, 0.04, 0.24);
  const thrArm = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.14, 0.025), chromeMat);
  thrArm.position.y = 0.07;
  const thrKnob = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.08, 10), darkMetalMat);
  thrKnob.rotation.z = Math.PI / 2;
  thrKnob.position.y = 0.14;
  throttleLeverPivot.add(thrArm, thrKnob);
  cockpitGroup.add(throttleLeverPivot);

  // Animated Gear & Flaps Levers
  const gearLeverPivot = new THREE.Group();
  gearLeverPivot.position.set(0.34, 0.12, 0.24);
  const gearArm = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.09, 0.018), chromeMat);
  gearArm.position.z = 0.04;
  const gearKnob = new THREE.Mesh(new THREE.SphereGeometry(0.024, 10, 8), fuseMat);
  gearKnob.position.z = 0.085;
  gearLeverPivot.add(gearArm, gearKnob);
  cockpitGroup.add(gearLeverPivot);

  const flapsLeverPivot = new THREE.Group();
  flapsLeverPivot.position.set(0.08, 0.04, 0.26);
  const flapsArm = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.11, 0.02), accentMat);
  flapsArm.position.y = 0.055;
  flapsLeverPivot.add(flapsArm);
  cockpitGroup.add(flapsLeverPivot);

  // Clickable 3D Cockpit Switches (with userData.cockpitAction)
  const cockpitButtons: {action: CockpitAction; mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial}[] = [];
  const btnDefs: {action: CockpitAction; x: number; y: number; z: number; color: number}[] = [
    {action: 'engine', x: -0.07, y: 0.24, z: 0.22, color: 0x22c55e},
    {action: 'lights', x: 0.01, y: 0.24, z: 0.22, color: 0x38bdf8},
    {action: 'brakes', x: 0.09, y: 0.24, z: 0.22, color: 0xef4444},
    {action: 'gear', x: 0.34, y: 0.12, z: 0.29, color: 0xfacc15},
    {action: 'flaps', x: 0.08, y: 0.09, z: 0.26, color: 0x38bdf8},
  ];
  const btnGeo = new THREE.BoxGeometry(0.06, 0.036, 0.04);
  disposables.push(btnGeo);

  for (const b of btnDefs) {
    const mat = new THREE.MeshStandardMaterial({
      color: b.color,
      emissive: b.color,
      emissiveIntensity: 0.4,
      roughness: 0.3,
    });
    const mesh = new THREE.Mesh(btnGeo, mat);
    mesh.position.set(b.x, b.y, b.z);
    mesh.userData.cockpitAction = b.action;
    cockpitGroup.add(mesh);
    cockpitButtons.push({action: b.action, mesh, mat});
    disposables.push(mat);
  }

  cockpitGroup.visible = false;
  root.add(cockpitGroup);

  let uiRefreshTimer = 0;

  return {
    root,
    specs,
    propellers,
    turbineFans,
    gearGroups,
    aileronLeft: leftWingCtrl.aileron,
    aileronRight: rightWingCtrl.aileron,
    flapLeft: leftWingCtrl.flap,
    flapRight: rightWingCtrl.flap,
    elevator,
    rudder,
    strobeLight,
    strobeMat,
    landingSpot,
    landingLightCone,
    cockpitGroup,
    yokePivot,
    throttleLeverPivot,
    gearLeverPivot,
    flapsLeverPivot,
    cockpitButtons,
    pfdScreen,
    mfdScreen,
    updateVisuals(dt, t, pitchInput, rollInput, yawInput, destIcao) {
      const spinSpeed = (t.engineN1 / 100) * 38;
      for (const p of propellers) {
        p.rotation.z += spinSpeed * dt;
      }
      for (const f of turbineFans) {
        f.rotation.z += spinSpeed * 1.4 * dt;
      }

      // Control surfaces
      leftWingCtrl.aileron.rotation.x = rollInput * 0.45;
      rightWingCtrl.aileron.rotation.x = -rollInput * 0.45;
      elevator.rotation.x = -pitchInput * 0.42;
      rudder.rotation.y = -yawInput * 0.42;

      const flapAngle = t.flaps * 0.55;
      leftWingCtrl.flap.rotation.x = flapAngle;
      rightWingCtrl.flap.rotation.x = flapAngle;

      // Landing gear retraction
      const fold = 1 - t.gearTransition;
      for (let i = 0; i < gearGroups.length; i++) {
        gearGroups[i].rotation.x = fold * (i === 0 ? -1.45 : 1.45);
        gearGroups[i].visible = t.gearTransition > 0.04;
      }

      // Strobe & Landing lights
      const pulse = Math.sin(performance.now() * 0.008) > 0.72;
      strobeMat.color.setHex(t.lightsOn && pulse ? 0xffffff : 0x334155);
      landingSpot.intensity = t.lightsOn ? 5.5 : 0;
      landingLightCone.visible = t.lightsOn && !cockpitGroup.visible;

      // Cockpit animations when inside
      if (cockpitGroup.visible) {
        yokePivot.rotation.z = -rollInput * 0.55;
        yokePivot.rotation.x = pitchInput * 0.24;
        throttleLeverPivot.rotation.x = -0.45 + t.throttle * 0.9;
        gearLeverPivot.rotation.x = t.gearDown ? 0.35 : -0.35;
        flapsLeverPivot.rotation.x = -0.35 + t.flaps * 0.7;

        for (const btn of cockpitButtons) {
          let active = false;
          if (btn.action === 'engine') active = t.engineRunning || t.engineStarting;
          else if (btn.action === 'lights') active = t.lightsOn;
          else if (btn.action === 'brakes') active = t.brakes;
          else if (btn.action === 'gear') active = t.gearDown;
          else if (btn.action === 'flaps') active = t.flaps > 0;
          btn.mat.emissiveIntensity = active ? 1.2 : 0.18;
        }

        uiRefreshTimer += dt;
        if (uiRefreshTimer >= 0.05) {
          uiRefreshTimer = 0;
          drawCockpitPFD(pfdScreen.ctx, pfdScreen.texture, t);
          drawCockpitMFD(mfdScreen.ctx, mfdScreen.texture, t, destIcao);
        }
      }
    },
    dispose() {
      for (const d of disposables) {
        d.dispose();
      }
      root.removeFromParent();
    },
  };
}
