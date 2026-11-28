import * as THREE from 'three';
import {AIRPORTS, COASTLINE_X, SEA_LEVEL, WORLD_SIZE} from '../constants.ts';
import {AirportConfig, TimeOfDayPreset, WeatherPreset} from '../types.ts';
import {
  createApronTexture,
  createRunwayTexture,
  createTerrainDetailTexture,
} from './ProceduralTextures.ts';

export interface AirportRuntime {
  config: AirportConfig;
  group: THREE.Group;
  gateWorldPos: THREE.Vector3;
  runwayStartWorldPos: THREE.Vector3;
  windsockPivot: THREE.Group;
  papiLights: THREE.MeshBasicMaterial[];
  beaconLightMat: THREE.MeshBasicMaterial;
  gateRingMesh: THREE.Mesh;
  runwayLightMat: THREE.MeshBasicMaterial;
}

export interface WeatherState {
  preset: WeatherPreset;
  windSpeedKts: number;
  windDirDeg: number;
  rainIntensity: number;
  turbulence: number;
}

// Pre-allocated scratch helpers
const _v1 = new THREE.Vector3();
const _c1 = new THREE.Color();
const _c2 = new THREE.Color();
const _c3 = new THREE.Color();
const _dummy = new THREE.Object3D();

export function airportLocalToWorld(
  airport: AirportConfig,
  localRight: number,
  localForward: number,
  out = new THREE.Vector3()
): THREE.Vector3 {
  const rad = THREE.MathUtils.degToRad(airport.runwayHeadingDeg);
  const sin = Math.sin(rad);
  const cos = Math.cos(rad);
  // forward = (sin, -cos), right = (cos, sin)
  const wx = airport.x + localRight * cos + localForward * sin;
  const wz = airport.z + localRight * sin - localForward * cos;
  return out.set(wx, airport.elevation, wz);
}

export function worldToAirportLocal(
  airport: AirportConfig,
  worldX: number,
  worldZ: number
): {right: number; forward: number} {
  const dx = worldX - airport.x;
  const dz = worldZ - airport.z;
  const rad = THREE.MathUtils.degToRad(airport.runwayHeadingDeg);
  const sin = Math.sin(rad);
  const cos = Math.cos(rad);
  const right = dx * cos + dz * sin;
  const forward = dx * sin - dz * cos;
  return {right, forward};
}

function hash2D(x: number, z: number): number {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function smoothNoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm(x: number, z: number): number {
  let val = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < 4; i++) {
    val += amp * smoothNoise(x * freq, z * freq);
    freq *= 2.05;
    amp *= 0.5;
  }
  return val;
}

export function getTerrainHeight(x: number, z: number): number {
  // Base rolling landscape
  let h = 10 + fbm(x * 0.00028 + 3.1, z * 0.00028 + 7.4) * 55;

  // Carpathian mountain arc (center-north-west to center-east)
  const ridgeDist = Math.abs(z + 1600 - Math.sin(x * 0.00035) * 1400);
  const mountainMask =
    Math.exp(-(ridgeDist * ridgeDist) / (2 * 2200 * 2200)) *
    THREE.MathUtils.smoothstep(x, -9500, -4500) *
    (1 - THREE.MathUtils.smoothstep(x, 2200, 5600));

  if (mountainMask > 0.01) {
    const crags = Math.pow(fbm(x * 0.00065 + 11.2, z * 0.00065 + 2.7), 1.45);
    h += mountainMask * (140 + crags * 560);
  }

  // Transylvanian hills near Cluj
  const clujHills = fbm(x * 0.00045 + 19.0, z * 0.00045 + 5.0);
  h += THREE.MathUtils.smoothstep(-z, 1500, 6500) * clujHills * 95;

  // Eastern Black Sea slope
  if (x > COASTLINE_X - 700) {
    const seaBlend = THREE.MathUtils.smoothstep(x, COASTLINE_X - 700, COASTLINE_X + 600);
    h = THREE.MathUtils.lerp(h, -18, seaBlend);
  }

  // Flatten smoothly around all airports (runways + aprons)
  for (const ap of AIRPORTS) {
    const local = worldToAirportLocal(ap, x, z);
    const halfLen = ap.runwayLength * 0.58 + 260;
    const halfWid = 360;
    const dx = Math.max(0, Math.abs(local.right - ap.apronOffsetLocal[0] * 0.35) - halfWid);
    const dz = Math.max(0, Math.abs(local.forward) - halfLen);
    const dist = Math.hypot(dx, dz);
    if (dist < 420) {
      const t = THREE.MathUtils.smoothstep(dist, 0, 420);
      h = THREE.MathUtils.lerp(ap.elevation, h, t);
    }
  }

  return h;
}

export class WorldBuilder {
  root = new THREE.Group();
  airports: AirportRuntime[] = [];
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  skyMesh!: THREE.Mesh;
  skyMaterial!: THREE.ShaderMaterial;
  starsPoints!: THREE.Points;
  cloudsInstanced!: THREE.InstancedMesh;
  cloudClusters: {x: number; y: number; z: number; scale: number; count: number; offset: number}[] = [];
  rainLines!: THREE.LineSegments;
  rainPositions!: Float32Array;
  waterMesh!: THREE.Mesh;
  cityWindowMat!: THREE.MeshStandardMaterial;
  radarDishes: THREE.Object3D[] = [];
  fog = new THREE.FogExp2(0x9bc4e8, 0.00014);

  timeHours = 11.5; // 0..24
  timePreset: TimeOfDayPreset = 'zi';
  weather: WeatherState = {
    preset: 'senin',
    windSpeedKts: 6,
    windDirDeg: 250,
    rainIntensity: 0,
    turbulence: 0.05,
  };
  private lightningIntensity = 0;
  private nextLightningTimer = 4;
  private disposables: {dispose: () => void}[] = [];

  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    private isSoftwareGl: boolean
  ) {
    this.scene.fog = this.fog;

    this.hemiLight = new THREE.HemisphereLight(0x9bd0ff, 0x3b4d32, 0.9);
    this.root.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff4e0, 2.4);
    this.sunLight.position.set(120, 180, 90);
    if (!isSoftwareGl) {
      this.sunLight.castShadow = true;
      this.sunLight.shadow.mapSize.set(2048, 2048);
      const d = 140;
      this.sunLight.shadow.camera.left = -d;
      this.sunLight.shadow.camera.right = d;
      this.sunLight.shadow.camera.top = d;
      this.sunLight.shadow.camera.bottom = -d;
      this.sunLight.shadow.camera.near = 10;
      this.sunLight.shadow.camera.far = 520;
      this.sunLight.shadow.bias = -0.0005;
      this.sunLight.shadow.normalBias = 0.04;
    }
    this.root.add(this.sunLight);
    this.root.add(this.sunLight.target);

    this.buildSkyAndStars();
    this.buildTerrain();
    this.buildBlackSea();
    this.buildAirports();
    this.buildTreesAndCities();
    this.buildClouds();
    this.buildRain();

    this.scene.add(this.root);
    this.applyTimeOfDay(0);
  }

  private buildSkyAndStars() {
    const skyGeo = new THREE.SphereGeometry(15500, 32, 20);
    this.skyMaterial = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTopColor: {value: new THREE.Color(0x1f5fb8)},
        uHorizonColor: {value: new THREE.Color(0xaad2f5)},
        uSunDir: {value: new THREE.Vector3(0.4, 0.7, 0.3).normalize()},
        uSunColor: {value: new THREE.Color(0xfff0cc)},
        uSunStrength: {value: 1.0},
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform vec3 uTopColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uSunStrength;
        varying vec3 vWorldDir;
        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = clamp(dir.y, 0.0, 1.0);
          vec3 sky = mix(uHorizonColor, uTopColor, pow(h, 0.55));
          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          float halo = pow(sunDot, 16.0) * 0.45 * uSunStrength;
          float disc = smoothstep(0.9982, 0.9994, sunDot) * 1.4 * uSunStrength;
          sky += uSunColor * (halo + disc);
          gl_FragColor = vec4(sky, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, this.skyMaterial);
    this.skyMesh.frustumCulled = false;
    this.root.add(this.skyMesh);
    this.disposables.push(skyGeo, this.skyMaterial);

    // Night starfield
    const starCount = 700;
    const starPos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(0.1 + Math.random() * 0.9);
      const r = 14200;
      starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPos[i * 3 + 1] = r * Math.cos(phi);
      starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    const starMat = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 26,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0,
      fog: false,
    });
    this.starsPoints = new THREE.Points(starGeo, starMat);
    this.root.add(this.starsPoints);
    this.disposables.push(starGeo, starMat);
  }

  private buildTerrain() {
    const segs = 200;
    const geo = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);

    const cSand = new THREE.Color(0xcab98b);
    const cPlain = new THREE.Color(0x527d44);
    const cFarm = new THREE.Color(0x748947);
    const cForest = new THREE.Color(0x2f5434);
    const cRock = new THREE.Color(0x63676e);
    const cSnow = new THREE.Color(0xeef2f6);
    const cTmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const y = getTerrainHeight(x, z);
      pos.setY(i, y);

      if (y < 4) {
        cTmp.copy(cSand);
      } else if (y < 85) {
        const patch = smoothNoise(x * 0.0012, z * 0.0012);
        cTmp.copy(cPlain).lerp(cFarm, patch);
      } else if (y < 270) {
        const t = THREE.MathUtils.smoothstep(y, 85, 270);
        cTmp.copy(cPlain).lerp(cForest, t);
      } else if (y < 470) {
        const t = THREE.MathUtils.smoothstep(y, 270, 470);
        cTmp.copy(cForest).lerp(cRock, t);
      } else {
        const t = THREE.MathUtils.smoothstep(y, 470, 580);
        cTmp.copy(cRock).lerp(cSnow, t);
      }
      colors[i * 3] = cTmp.r;
      colors[i * 3 + 1] = cTmp.g;
      colors[i * 3 + 2] = cTmp.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const detailTex = createTerrainDetailTexture(maxAniso);
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: detailTex,
      roughness: 0.92,
      metalness: 0.02,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    this.root.add(mesh);
    this.disposables.push(geo, detailTex, mat);
  }

  private buildBlackSea() {
    const seaWidth = 10000;
    const seaGeo = new THREE.PlaneGeometry(seaWidth, WORLD_SIZE, 1, 1);
    seaGeo.rotateX(-Math.PI / 2);
    const seaMat = new THREE.MeshPhysicalMaterial({
      color: 0x0b4b6f,
      roughness: 0.16,
      metalness: 0.15,
      clearcoat: 0.9,
      clearcoatRoughness: 0.12,
    });
    this.waterMesh = new THREE.Mesh(seaGeo, seaMat);
    this.waterMesh.position.set(COASTLINE_X + seaWidth * 0.48, SEA_LEVEL, 0);
    this.waterMesh.receiveShadow = true;
    this.root.add(this.waterMesh);
    this.disposables.push(seaGeo, seaMat);
  }

  private buildAirports() {
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const apronTex = createApronTexture(maxAniso);
    apronTex.repeat.set(3, 3);
    this.disposables.push(apronTex);

    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0xb6bec8,
      roughness: 0.78,
      metalness: 0.05,
    });
    const darkRoofMat = new THREE.MeshStandardMaterial({
      color: 0x263142,
      roughness: 0.55,
      metalness: 0.3,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x1d4e78,
      roughness: 0.12,
      metalness: 0.7,
      emissive: 0x0c2238,
      emissiveIntensity: 0.5,
    });
    const romataBlueMat = new THREE.MeshStandardMaterial({
      color: 0x0b4ea2,
      roughness: 0.4,
      metalness: 0.25,
    });
    const apronMat = new THREE.MeshStandardMaterial({
      map: apronTex,
      roughness: 0.85,
      metalness: 0.05,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.disposables.push(concreteMat, darkRoofMat, glassMat, romataBlueMat, apronMat);

    for (const ap of AIRPORTS) {
      const apGroup = new THREE.Group();
      apGroup.position.set(ap.x, ap.elevation, ap.z);
      apGroup.rotation.y = -THREE.MathUtils.degToRad(ap.runwayHeadingDeg);

      // Runway
      const rwyTex = createRunwayTexture(ap.runwayHeadingDeg, maxAniso);
      const rwyGeo = new THREE.PlaneGeometry(ap.runwayWidth, ap.runwayLength);
      rwyGeo.rotateX(-Math.PI / 2);
      const rwyMat = new THREE.MeshStandardMaterial({
        map: rwyTex,
        roughness: 0.82,
        metalness: 0.05,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      const rwyMesh = new THREE.Mesh(rwyGeo, rwyMat);
      rwyMesh.position.y = 0.08;
      rwyMesh.receiveShadow = true;
      apGroup.add(rwyMesh);
      this.disposables.push(rwyTex, rwyGeo, rwyMat);

      // Apron slab & connecting taxiways
      const apronSign = Math.sign(ap.apronOffsetLocal[0]) || 1;
      const apronGeo = new THREE.PlaneGeometry(130, 210);
      apronGeo.rotateX(-Math.PI / 2);
      const apronMesh = new THREE.Mesh(apronGeo, apronMat);
      apronMesh.position.set(ap.apronOffsetLocal[0], 0.06, -ap.apronOffsetLocal[1]);
      apronMesh.receiveShadow = true;
      apGroup.add(apronMesh);
      this.disposables.push(apronGeo);

      // Taxiway link to runway threshold & mid
      const taxiWidth = 18;
      const taxiConnectorLen = Math.abs(ap.apronOffsetLocal[0]) - ap.runwayWidth * 0.4;
      const taxiGeo = new THREE.PlaneGeometry(taxiConnectorLen, taxiWidth);
      taxiGeo.rotateX(-Math.PI / 2);
      const taxiMat = new THREE.MeshStandardMaterial({
        color: 0x2f343d,
        roughness: 0.86,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      this.disposables.push(taxiGeo, taxiMat);

      for (const fz of [ap.apronOffsetLocal[1] - 80, ap.runwayStartOffsetLocal[1] + 40]) {
        const connector = new THREE.Mesh(taxiGeo, taxiMat);
        connector.position.set(apronSign * (ap.runwayWidth * 0.4 + taxiConnectorLen * 0.5), 0.065, -fz);
        connector.receiveShadow = true;
        apGroup.add(connector);
      }
      // Parallel taxiway spine
      const spineLen = Math.abs(ap.runwayStartOffsetLocal[1] - ap.apronOffsetLocal[1]) + 160;
      const spineGeo = new THREE.PlaneGeometry(taxiWidth, spineLen);
      spineGeo.rotateX(-Math.PI / 2);
      const spine = new THREE.Mesh(spineGeo, taxiMat);
      spine.position.set(
        apronSign * (Math.abs(ap.apronOffsetLocal[0]) - 45),
        0.066,
        -(ap.runwayStartOffsetLocal[1] + ap.apronOffsetLocal[1]) * 0.5
      );
      spine.receiveShadow = true;
      apGroup.add(spine);
      this.disposables.push(spineGeo);

      // Parking Gate Highlight Ring
      const gateRingGeo = new THREE.RingGeometry(10, 13.5, 32);
      gateRingGeo.rotateX(-Math.PI / 2);
      const gateRingMat = new THREE.MeshBasicMaterial({
        color: 0xfacc15,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85,
      });
      const gateRingMesh = new THREE.Mesh(gateRingGeo, gateRingMat);
      gateRingMesh.position.set(ap.gateOffsetLocal[0], 0.16, -ap.gateOffsetLocal[1]);
      apGroup.add(gateRingMesh);
      this.disposables.push(gateRingGeo, gateRingMat);

      // Control Tower (multi-part composite)
      const tower = new THREE.Group();
      tower.position.set(ap.towerOffsetLocal[0], 0, -ap.towerOffsetLocal[1]);
      const tBase = new THREE.Mesh(new THREE.CylinderGeometry(7, 8.5, 6, 8), concreteMat);
      tBase.position.y = 3;
      const tShaft = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 4.6, 26, 12), concreteMat);
      tShaft.position.y = 19;
      tShaft.castShadow = true;
      const tCab = new THREE.Mesh(new THREE.CylinderGeometry(6.5, 4.5, 5, 10), glassMat);
      tCab.position.y = 34;
      const tRoof = new THREE.Mesh(new THREE.CylinderGeometry(7.2, 6.8, 1.4, 10), darkRoofMat);
      tRoof.position.y = 37.2;
      const radarDish = new THREE.Mesh(new THREE.BoxGeometry(4.4, 1.1, 0.7), romataBlueMat);
      radarDish.position.y = 39.2;
      this.radarDishes.push(radarDish);
      const beaconLightMat = new THREE.MeshBasicMaterial({color: 0xff2222});
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.65, 10, 8), beaconLightMat);
      beacon.position.y = 40.6;
      tower.add(tBase, tShaft, tCab, tRoof, radarDish, beacon);
      apGroup.add(tower);
      this.disposables.push(beaconLightMat);

      // Terminal Building (multi-part)
      const terminal = new THREE.Group();
      terminal.position.set(ap.terminalOffsetLocal[0], 0, -ap.terminalOffsetLocal[1]);
      const termBody = new THREE.Mesh(new THREE.BoxGeometry(34, 12, 92), concreteMat);
      termBody.position.y = 6;
      termBody.castShadow = true;
      termBody.receiveShadow = true;
      const termGlass = new THREE.Mesh(new THREE.BoxGeometry(34.6, 6.5, 84), glassMat);
      termGlass.position.y = 6.5;
      const termRoof = new THREE.Mesh(new THREE.BoxGeometry(40, 2, 98), darkRoofMat);
      termRoof.position.y = 13;
      const termBrand = new THREE.Mesh(new THREE.BoxGeometry(35.2, 2.2, 32), romataBlueMat);
      termBrand.position.y = 11.4;
      terminal.add(termBody, termGlass, termRoof, termBrand);
      apGroup.add(terminal);

      // Hangar Building
      const hangar = new THREE.Group();
      hangar.position.set(ap.hangarOffsetLocal[0], 0, -ap.hangarOffsetLocal[1]);
      const hWalls = new THREE.Mesh(new THREE.BoxGeometry(34, 11, 42), concreteMat);
      hWalls.position.y = 5.5;
      hWalls.castShadow = true;
      const hRoof = new THREE.Mesh(
        new THREE.CylinderGeometry(18, 18, 43, 14, 1, false, 0, Math.PI),
        romataBlueMat
      );
      hRoof.rotation.z = Math.PI / 2;
      hRoof.rotation.y = Math.PI / 2;
      hRoof.position.y = 11;
      hangar.add(hWalls, hRoof);
      apGroup.add(hangar);

      // Windsock pole & cone
      const windsockBase = new THREE.Group();
      windsockBase.position.set(-apronSign * 36, 0, -ap.runwayStartOffsetLocal[1] * 0.65);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 9, 8), concreteMat);
      pole.position.y = 4.5;
      const windsockPivot = new THREE.Group();
      windsockPivot.position.y = 8.8;
      const sockMat = new THREE.MeshStandardMaterial({color: 0xff6a00, roughness: 0.6});
      const sock = new THREE.Mesh(new THREE.ConeGeometry(0.65, 3.4, 10, 1, true), sockMat);
      sock.rotation.x = Math.PI / 2;
      sock.position.z = 1.7;
      windsockPivot.add(sock);
      windsockBase.add(pole, windsockPivot);
      apGroup.add(windsockBase);
      this.disposables.push(sockMat);

      // Runway Edge Lights (Instanced per airport)
      const lightGeo = new THREE.SphereGeometry(0.55, 8, 6);
      const runwayLightMat = new THREE.MeshBasicMaterial({color: 0xfff3c4});
      const edgeCount = 26;
      const edgeLights = new THREE.InstancedMesh(lightGeo, runwayLightMat, edgeCount * 2);
      let idx = 0;
      for (let i = 0; i < edgeCount; i++) {
        const zOff = -ap.runwayLength * 0.48 + (i / (edgeCount - 1)) * ap.runwayLength * 0.96;
        for (const side of [-1, 1]) {
          _dummy.position.set(side * (ap.runwayWidth * 0.52), 0.45, zOff);
          _dummy.scale.setScalar(1);
          _dummy.updateMatrix();
          edgeLights.setMatrixAt(idx++, _dummy.matrix);
        }
      }
      edgeLights.instanceMatrix.needsUpdate = true;
      edgeLights.computeBoundingSphere();
      apGroup.add(edgeLights);

      // PAPI Lights (4 approach slope lights on left side of start end)
      const papiLights: THREE.MeshBasicMaterial[] = [];
      const papiGeo = new THREE.SphereGeometry(0.95, 10, 8);
      for (let p = 0; p < 4; p++) {
        const pMat = new THREE.MeshBasicMaterial({color: p < 2 ? 0xffffff : 0xff2b2b});
        const pMesh = new THREE.Mesh(papiGeo, pMat);
        pMesh.position.set(-ap.runwayWidth * 0.68 - p * 4.2, 0.9, -ap.runwayStartOffsetLocal[1] - 110);
        apGroup.add(pMesh);
        papiLights.push(pMat);
        this.disposables.push(pMat);
      }
      this.disposables.push(lightGeo, runwayLightMat, papiGeo);

      this.root.add(apGroup);

      const gateWorldPos = airportLocalToWorld(
        ap,
        ap.gateOffsetLocal[0],
        ap.gateOffsetLocal[1],
        new THREE.Vector3()
      );
      const runwayStartWorldPos = airportLocalToWorld(
        ap,
        ap.runwayStartOffsetLocal[0],
        ap.runwayStartOffsetLocal[1],
        new THREE.Vector3()
      );

      this.airports.push({
        config: ap,
        group: apGroup,
        gateWorldPos,
        runwayStartWorldPos,
        windsockPivot,
        papiLights,
        beaconLightMat,
        gateRingMesh,
        runwayLightMat,
      });
    }
  }

  private isNearAnyAirport(x: number, z: number, pad = 420): boolean {
    for (const ap of AIRPORTS) {
      const local = worldToAirportLocal(ap, x, z);
      if (
        Math.abs(local.forward) < ap.runwayLength * 0.55 + pad &&
        Math.abs(local.right) < pad + 240
      ) {
        return true;
      }
    }
    return false;
  }

  private buildTreesAndCities() {
    // 1. Pine & Hill Trees (InstancedMesh)
    const treeCount = 1800;
    const coneGeo = new THREE.ConeGeometry(4.5, 15, 6);
    coneGeo.translate(0, 9.5, 0);
    const treeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.88,
      metalness: 0.0,
    });
    const trees = new THREE.InstancedMesh(coneGeo, treeMat, treeCount);
    let placed = 0;
    for (let i = 0; i < treeCount * 3 && placed < treeCount; i++) {
      const x = (hash2D(i, 1.3) - 0.5) * (WORLD_SIZE * 0.85);
      const z = (hash2D(i, 9.7) - 0.5) * (WORLD_SIZE * 0.85);
      if (x > COASTLINE_X - 450) continue;
      if (this.isNearAnyAirport(x, z, 360)) continue;
      const y = getTerrainHeight(x, z);
      if (y < 6 || y > 360) continue;

      _dummy.position.set(x, y - 0.5, z);
      const s = 0.75 + hash2D(i, 4.4) * 0.9;
      _dummy.scale.set(s, s * (0.9 + hash2D(i, 2.2) * 0.4), s);
      _dummy.rotation.y = hash2D(i, 5.1) * Math.PI * 2;
      _dummy.updateMatrix();
      trees.setMatrixAt(placed, _dummy.matrix);

      const shade = 0.78 + hash2D(i, 7.8) * 0.35;
      _c1.setRGB(0.14 * shade, 0.34 * shade, 0.17 * shade);
      trees.setColorAt(placed, _c1);
      placed++;
    }
    trees.count = placed;
    trees.instanceMatrix.needsUpdate = true;
    if (trees.instanceColor) trees.instanceColor.needsUpdate = true;
    trees.computeBoundingSphere();
    this.root.add(trees);
    this.disposables.push(coneGeo, treeMat);

    // 2. City & Town Buildings around the 4 Romanian cities
    const bldgCount = 460;
    const bldgGeo = new THREE.BoxGeometry(1, 1, 1);
    bldgGeo.translate(0, 0.5, 0);
    this.cityWindowMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.65,
      metalness: 0.15,
      emissive: 0xffd28a,
      emissiveIntensity: 0.0,
    });
    const buildings = new THREE.InstancedMesh(bldgGeo, this.cityWindowMat, bldgCount);
    let bPlaced = 0;

    const cityCenters = [
      {x: -1000, z: 4550, r: 1200, count: 180, maxH: 48}, // București
      {x: -6200, z: -3450, r: 900, count: 100, maxH: 36}, // Cluj
      {x: -1800, z: -250, r: 700, count: 90, maxH: 28}, // Brașov
      {x: 6150, z: 3800, r: 800, count: 90, maxH: 34}, // Constanța
    ];

    let seed = 100;
    for (const c of cityCenters) {
      for (let k = 0; k < c.count && bPlaced < bldgCount; k++) {
        seed++;
        const ang = hash2D(seed, 1.1) * Math.PI * 2;
        const rad = Math.sqrt(hash2D(seed, 2.3)) * c.r;
        const bx = c.x + Math.cos(ang) * rad;
        const bz = c.z + Math.sin(ang) * rad;
        if (bx > COASTLINE_X - 250 || this.isNearAnyAirport(bx, bz, 440)) continue;
        const by = getTerrainHeight(bx, bz);
        if (by < 3) continue;

        const w = 16 + hash2D(seed, 3.7) * 26;
        const d = 16 + hash2D(seed, 4.9) * 26;
        const h = 10 + Math.pow(hash2D(seed, 5.5), 1.5) * c.maxH;
        _dummy.position.set(bx, by - 0.5, bz);
        _dummy.scale.set(w, h, d);
        _dummy.rotation.y = (hash2D(seed, 6.1) - 0.5) * 0.4;
        _dummy.updateMatrix();
        buildings.setMatrixAt(bPlaced, _dummy.matrix);

        const tone = 0.55 + hash2D(seed, 7.2) * 0.35;
        _c1.setRGB(tone * 0.92, tone * 0.93, tone);
        buildings.setColorAt(bPlaced, _c1);
        bPlaced++;
      }
    }
    buildings.count = bPlaced;
    buildings.instanceMatrix.needsUpdate = true;
    if (buildings.instanceColor) buildings.instanceColor.needsUpdate = true;
    buildings.computeBoundingSphere();
    this.root.add(buildings);
    this.disposables.push(bldgGeo, this.cityWindowMat);
  }

  private buildClouds() {
    const numClusters = 52;
    const puffsPerCluster = 5;
    const totalPuffs = numClusters * puffsPerCluster;
    const puffGeo = new THREE.IcosahedronGeometry(1, 2);
    const puffMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.95,
      metalness: 0.0,
      transparent: true,
      opacity: 0.88,
    });
    this.cloudsInstanced = new THREE.InstancedMesh(puffGeo, puffMat, totalPuffs);
    this.cloudsInstanced.frustumCulled = false;

    for (let c = 0; c < numClusters; c++) {
      this.cloudClusters.push({
        x: (Math.random() - 0.5) * 19000,
        y: 520 + Math.random() * 750,
        z: (Math.random() - 0.5) * 19000,
        scale: 120 + Math.random() * 190,
        count: puffsPerCluster,
        offset: c * puffsPerCluster,
      });
    }
    this.syncCloudMatrices();
    this.root.add(this.cloudsInstanced);
    this.disposables.push(puffGeo, puffMat);
  }

  private syncCloudMatrices() {
    let idx = 0;
    for (let c = 0; c < this.cloudClusters.length; c++) {
      const cl = this.cloudClusters[c];
      for (let p = 0; p < cl.count; p++) {
        const ang = (p / cl.count) * Math.PI * 2 + c;
        const dist = p === 0 ? 0 : cl.scale * 0.55;
        _dummy.position.set(
          cl.x + Math.cos(ang) * dist,
          cl.y + (p === 0 ? cl.scale * 0.15 : 0),
          cl.z + Math.sin(ang) * dist
        );
        const s = p === 0 ? cl.scale * 0.85 : cl.scale * 0.58;
        _dummy.scale.set(s * 1.45, s * 0.58, s * 1.15);
        _dummy.rotation.set(0, c * 0.7, 0);
        _dummy.updateMatrix();
        this.cloudsInstanced.setMatrixAt(idx++, _dummy.matrix);
      }
    }
    this.cloudsInstanced.instanceMatrix.needsUpdate = true;
  }

  private buildRain() {
    const dropCount = 900;
    this.rainPositions = new Float32Array(dropCount * 6);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.rainPositions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0xcbdcf0,
      transparent: true,
      opacity: 0.45,
    });
    this.rainLines = new THREE.LineSegments(geo, mat);
    this.rainLines.frustumCulled = false;
    this.rainLines.visible = false;
    this.root.add(this.rainLines);
    this.disposables.push(geo, mat);

    for (let i = 0; i < dropCount; i++) {
      const rx = (Math.random() - 0.5) * 90;
      const ry = (Math.random() - 0.5) * 60;
      const rz = (Math.random() - 0.5) * 90;
      this.rainPositions[i * 6] = rx;
      this.rainPositions[i * 6 + 1] = ry;
      this.rainPositions[i * 6 + 2] = rz;
      this.rainPositions[i * 6 + 3] = rx;
      this.rainPositions[i * 6 + 4] = ry - 2.6;
      this.rainPositions[i * 6 + 5] = rz;
    }
  }

  setWeather(preset: WeatherPreset) {
    this.weather.preset = preset;
    switch (preset) {
      case 'senin':
        this.weather.windSpeedKts = 5;
        this.weather.windDirDeg = 230;
        this.weather.rainIntensity = 0;
        this.weather.turbulence = 0.04;
        break;
      case 'vant':
        this.weather.windSpeedKts = 24;
        this.weather.windDirDeg = 290;
        this.weather.rainIntensity = 0;
        this.weather.turbulence = 0.38;
        break;
      case 'ploaie':
        this.weather.windSpeedKts = 15;
        this.weather.windDirDeg = 210;
        this.weather.rainIntensity = 0.72;
        this.weather.turbulence = 0.28;
        break;
      case 'furtuna':
        this.weather.windSpeedKts = 34;
        this.weather.windDirDeg = 315;
        this.weather.rainIntensity = 1.0;
        this.weather.turbulence = 0.75;
        break;
    }
    this.applyTimeOfDay(0);
  }

  setTimeOfDay(preset: TimeOfDayPreset) {
    this.timePreset = preset;
    if (preset === 'rasarit') this.timeHours = 6.3;
    else if (preset === 'zi') this.timeHours = 12.5;
    else if (preset === 'apus') this.timeHours = 18.6;
    else if (preset === 'noapte') this.timeHours = 23.0;
    this.applyTimeOfDay(0);
  }

  private applyTimeOfDay(dt: number) {
    if (this.timePreset === 'ciclu') {
      this.timeHours = (this.timeHours + dt * 0.18) % 24; // full day every ~133s
    }

    // Sun angle: 6:00 sunrise (0), 12:00 zenith (PI/2), 18:00 sunset (PI)
    const sunAngle = ((this.timeHours - 6) / 24) * Math.PI * 2;
    const sunElev = Math.sin(sunAngle); // -1..1
    const sunHoriz = Math.cos(sunAngle);

    _v1.set(sunHoriz * 0.7, sunElev, -0.55).normalize();
    this.skyMaterial.uniforms.uSunDir.value.copy(_v1);

    const dayFactor = THREE.MathUtils.clamp((sunElev + 0.12) / 0.45, 0, 1);
    const sunsetFactor = THREE.MathUtils.clamp(1 - Math.abs(sunElev) / 0.25, 0, 1);
    const stormDark = this.weather.preset === 'furtuna' ? 0.55 : this.weather.preset === 'ploaie' ? 0.3 : 0;

    // Sky colors
    const nightTop = _c1.setHex(0x040814);
    const dayTop = _c2.setHex(0x1f62bd);
    const topColor = nightTop.clone().lerp(dayTop, dayFactor);
    if (stormDark > 0) topColor.lerp(_c3.setHex(0x1e293b), stormDark);

    const nightHoriz = _c1.setHex(0x0b1528);
    const dayHoriz = _c2.setHex(0xa8d1f5);
    const sunsetHoriz = _c3.setHex(0xf47b4a);
    const horizColor = nightHoriz.clone().lerp(dayHoriz, dayFactor);
    horizColor.lerp(sunsetHoriz, sunsetFactor * 0.72 * (1 - stormDark * 0.6));
    if (stormDark > 0) horizColor.lerp(_c3.setHex(0x475569), stormDark);

    this.skyMaterial.uniforms.uTopColor.value.copy(topColor);
    this.skyMaterial.uniforms.uHorizonColor.value.copy(horizColor);
    this.skyMaterial.uniforms.uSunColor.value
      .setHex(0xfff1cc)
      .lerp(_c3.setHex(0xff7235), sunsetFactor * 0.85);
    this.skyMaterial.uniforms.uSunStrength.value = dayFactor * (1 - stormDark * 0.85);

    this.fog.color.copy(horizColor);
    this.fog.density =
      this.weather.preset === 'furtuna'
        ? 0.00038
        : this.weather.preset === 'ploaie'
          ? 0.00026
          : 0.00012;

    // Stars & Night emissives
    const nightFactor = 1 - dayFactor;
    (this.starsPoints.material as THREE.PointsMaterial).opacity =
      nightFactor * (1 - stormDark) * 0.9;
    this.cityWindowMat.emissiveIntensity = nightFactor * 0.85;

    // Clouds tint
    const cloudMat = this.cloudsInstanced.material as THREE.MeshStandardMaterial;
    cloudMat.color
      .setHex(0xffffff)
      .lerp(_c1.setHex(0xffb48a), sunsetFactor * 0.5)
      .lerp(_c2.setHex(0x334155), Math.max(nightFactor * 0.78, stormDark * 0.82));

    // Lighting intensities
    this.hemiLight.intensity = 0.25 + dayFactor * 0.75 + this.lightningIntensity * 1.8;
    this.hemiLight.color.copy(horizColor).lerp(_c1.setHex(0xffffff), 0.35);
    this.sunLight.intensity =
      (0.1 + dayFactor * 2.4) * (1 - stormDark * 0.65) + this.lightningIntensity * 4.5;
    this.sunLight.color
      .setHex(0xfff4de)
      .lerp(_c1.setHex(0xff8e52), sunsetFactor * 0.75)
      .lerp(_c2.setHex(0x6e8ec8), nightFactor);

    // Airport lights glow
    const runwayGlow = 0.4 + nightFactor * 0.6 + stormDark * 0.35;
    for (const ap of this.airports) {
      ap.runwayLightMat.color.setHex(0xfff1bd).multiplyScalar(Math.min(1.5, runwayGlow));
    }
  }

  update(
    dt: number,
    cameraPos: THREE.Vector3,
    aircraftPos: THREE.Vector3,
    sunFocusPos: THREE.Vector3
  ) {
    // Keep sky dome centered on camera
    this.skyMesh.position.copy(cameraPos);
    this.starsPoints.position.copy(cameraPos);

    // Keep directional shadow frustum centered near aircraft/focus
    const sunDir = this.skyMaterial.uniforms.uSunDir.value as THREE.Vector3;
    const sunHeight = Math.max(0.25, sunDir.y);
    this.sunLight.position.set(
      sunFocusPos.x + sunDir.x * 220,
      sunFocusPos.y + sunHeight * 220,
      sunFocusPos.z + sunDir.z * 220
    );
    this.sunLight.target.position.copy(sunFocusPos);

    // Storm lightning
    if (this.weather.preset === 'furtuna') {
      this.nextLightningTimer -= dt;
      if (this.nextLightningTimer <= 0) {
        this.lightningIntensity = 1.0;
        this.nextLightningTimer = 3.5 + Math.random() * 6.5;
      }
      this.lightningIntensity = Math.max(0, this.lightningIntensity - dt * 5.5);
    } else {
      this.lightningIntensity = 0;
    }

    this.applyTimeOfDay(dt);

    // Wind vector in m/s
    const windMs = this.weather.windSpeedKts * 0.5144;
    const windRad = THREE.MathUtils.degToRad(this.weather.windDirDeg);
    const wx = Math.sin(windRad) * windMs;
    const wz = -Math.cos(windRad) * windMs;

    // Drift clouds gently
    for (const cl of this.cloudClusters) {
      cl.x += wx * dt * 0.55;
      cl.z += wz * dt * 0.55;
      if (cl.x > 10000) cl.x -= 20000;
      if (cl.x < -10000) cl.x += 20000;
      if (cl.z > 10000) cl.z -= 20000;
      if (cl.z < -10000) cl.z += 20000;
    }
    this.syncCloudMatrices();

    // Update rain particles around camera
    this.rainLines.visible = this.weather.rainIntensity > 0.05;
    if (this.rainLines.visible) {
      const count = this.rainPositions.length / 6;
      const fallSpeed = 38 + this.weather.rainIntensity * 18;
      for (let i = 0; i < count; i++) {
        const idx = i * 6;
        let x = this.rainPositions[idx] + wx * dt * 0.8;
        let y = this.rainPositions[idx + 1] - fallSpeed * dt;
        let z = this.rainPositions[idx + 2] + wz * dt * 0.8;

        if (y < cameraPos.y - 25) y += 55;
        if (y > cameraPos.y + 30) y -= 55;
        if (x < cameraPos.x - 45) x += 90;
        if (x > cameraPos.x + 45) x -= 90;
        if (z < cameraPos.z - 45) z += 90;
        if (z > cameraPos.z + 45) z -= 90;

        this.rainPositions[idx] = x;
        this.rainPositions[idx + 1] = y;
        this.rainPositions[idx + 2] = z;
        this.rainPositions[idx + 3] = x - wx * 0.05;
        this.rainPositions[idx + 4] = y - 2.6;
        this.rainPositions[idx + 5] = z - wz * 0.05;
      }
      this.rainLines.geometry.attributes.position.needsUpdate = true;
    }

    // Rotate tower radar dishes, windsocks, beacon blink, and PAPI glideslope lights
    const tNow = performance.now() * 0.001;
    for (const dish of this.radarDishes) {
      dish.rotation.y += dt * 1.4;
    }
    const blinkOn = Math.sin(tNow * 4.2) > 0.35;
    for (const ap of this.airports) {
      ap.beaconLightMat.color.setHex(blinkOn ? 0xff3333 : 0x450a0a);
      ap.windsockPivot.rotation.y =
        THREE.MathUtils.degToRad(ap.config.runwayHeadingDeg - this.weather.windDirDeg);
      const sockLift = THREE.MathUtils.clamp(this.weather.windSpeedKts / 28, 0.1, 1);
      ap.windsockPivot.rotation.x = -(1 - sockLift) * 0.65;

      // Gate pulse scale gently (on 3D ring, not UI dot)
      ap.gateRingMesh.rotation.z = tNow * 0.5;

      // Update PAPI lights relative to aircraft glideslope (ideal = 3.5 deg)
      const dist = aircraftPos.distanceTo(ap.runwayStartWorldPos);
      if (dist < 4200 && dist > 30) {
        const altAboveRwy = Math.max(0, aircraftPos.y - ap.config.elevation);
        const angleDeg = THREE.MathUtils.radToDeg(Math.atan2(altAboveRwy, dist));
        // 4 lights: below 2.6 = all red, ~3.5 = 2 white 2 red, above 4.4 = all white
        const whiteCount =
          angleDeg > 4.4 ? 4 : angleDeg > 3.8 ? 3 : angleDeg > 3.0 ? 2 : angleDeg > 2.4 ? 1 : 0;
        for (let p = 0; p < 4; p++) {
          ap.papiLights[p].color.setHex(p < whiteCount ? 0xffffff : 0xff2b2b);
        }
      }
    }
  }

  dispose() {
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
    this.root.removeFromParent();
  }
}
