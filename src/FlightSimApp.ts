import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import * as xb from 'xrblocks';
import {
  AircraftModelRuntime,
  buildAircraftModel,
  CockpitAction,
} from './aircraft/AircraftBuilder.ts';
import {AudioEngine} from './audio/AudioEngine.ts';
import {AIRCRAFT_CATALOG} from './constants.ts';
import {FlightPhysics} from './flight/FlightPhysics.ts';
import {GameStore} from './state/GameStore.ts';
import {
  CameraMode,
  ControlInputs,
  GameScreen,
  MissionConfig,
  TimeOfDayPreset,
  WeatherPreset,
} from './types.ts';
import {GameUI} from './ui/GameUI.ts';
import {airportLocalToWorld, WorldBuilder} from './world/WorldBuilder.ts';

// Pre-allocated scratch math helpers
const _vecA = new THREE.Vector3();
const _vecB = new THREE.Vector3();
const _vecC = new THREE.Vector3();
const _quatA = new THREE.Quaternion();
const _eulerA = new THREE.Euler(0, 0, 0, 'YXZ');
const _ndc = new THREE.Vector2();

export class FlightSimApp extends xb.Script {
  private store = new GameStore();
  private audio = new AudioEngine();
  private world!: WorldBuilder;
  private aircraftModel: AircraftModelRuntime | null = null;
  private physics: FlightPhysics | null = null;
  private ui!: GameUI;

  private screen: GameScreen = 'menu';
  private cameraMode: CameraMode = 'chase';
  private activeMission: MissionConfig | null = null;
  private originIcao = 'LROP';
  private destIcao = 'LRBV';
  private activeWeather: WeatherPreset = 'senin';
  private activeTime: TimeOfDayPreset = 'zi';

  private keysHeld = new Set<string>();
  private touchPitch = 0;
  private touchRoll = 0;
  private touchThrottle: number | null = null;
  private touchReverse = false;

  // Camera orbit & shake state
  private orbitYaw = 0.55;
  private orbitPitch = 0.22;
  private orbitDist = 22;
  private cockpitLookYaw = 0;
  private cockpitLookPitch = 0;
  private isDraggingView = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragMovedDist = 0;
  private cameraShake = 0;

  // 3D Destination Beacon Marker
  private destMarkerGroup = new THREE.Group();
  private destMarkerMesh!: THREE.Mesh;

  private raycaster = new THREE.Raycaster();
  private lastTimeMs = performance.now();
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;

  constructor(private isSoftwareGl: boolean) {
    super();
  }

  init() {
    const renderer = xb.core.renderer as THREE.WebGLRenderer;
    const scene = xb.core.scene;

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2)
    );
    renderer.shadowMap.enabled = !this.isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const pmrem = new THREE.PMREMGenerator(renderer);
    this.envRenderTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = this.envRenderTarget.texture;
    pmrem.dispose();

    this.world = new WorldBuilder(renderer, scene, this.isSoftwareGl);
    this.buildDestinationMarker();

    this.ui = new GameUI(this.store, {
      onStartMission: (m) => this.startMission(m),
      onStartFreeFlight: (orig, dest, w, t) => this.startFreeFlight(orig, dest, w, t),
      onEnterHangar: () => this.enterHangar(),
      onExitHangar: () => this.returnToMenu(),
      onPreviewAircraft: (id) => this.spawnPreviewAircraft(id),
      onBuyOrSelectAircraft: (id) => this.handleBuyOrSelect(id),
      onTogglePause: () => this.togglePause(),
      onResume: () => this.resumeFlight(),
      onRestartFlight: () => this.restartFlight(),
      onReturnToMenu: () => this.returnToMenu(),
      onCycleCamera: () => this.cycleCameraMode(),
      onToggleEngine: () => this.handleEngineToggle(),
      onToggleGear: () => this.handleGearToggle(),
      onCycleFlaps: () => this.handleFlapsCycle(),
      onToggleBrakes: () => this.handleBrakesToggle(),
      onToggleLights: () => this.handleLightsToggle(),
      onCompleteAtAirport: () => this.completeFlightSuccess(false),
      onSetWeather: (w) => {
        this.activeWeather = w;
        this.world.setWeather(w);
      },
      onSetTimeOfDay: (t) => {
        this.activeTime = t;
        this.world.setTimeOfDay(t);
      },
      onSetDestinationAirport: (icao) => {
        this.destIcao = icao;
        if (this.physics) {
          this.physics.destAirport = this.store.getAirport(icao);
        }
        this.ui.showToast(`Destinație GPS schimbată: ${icao}`);
      },
      onTouchYoke: (p, r) => {
        this.touchPitch = p;
        this.touchRoll = r;
      },
      onTouchThrottle: (val) => {
        this.touchThrottle = val;
      },
      onTouchReverse: (active) => {
        this.touchReverse = active;
      },
      onUnlockAudio: () => {
        this.audio.unlock();
        const s = this.store.getSettings();
        this.audio.setAudioConfig(s.audioEnabled, s.audioVolume);
      },
    });

    this.store.subscribe(() => {
      const s = this.store.getSettings();
      this.audio.setAudioConfig(s.audioEnabled, s.audioVolume);
      if (!this.isSoftwareGl) {
        const px =
          s.graphicsQuality === 'low'
            ? 1
            : s.graphicsQuality === 'medium'
              ? Math.min(window.devicePixelRatio, 1.5)
              : Math.min(window.devicePixelRatio, 2);
        renderer.setPixelRatio(px);
      }
    });

    this.setupInputListeners(renderer.domElement);
    this.setupMenuShowcase();
  }

  private buildDestinationMarker() {
    const geo = new THREE.TorusGeometry(28, 3.2, 10, 28);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.72,
    });
    this.destMarkerMesh = new THREE.Mesh(geo, mat);
    this.destMarkerGroup.add(this.destMarkerMesh);
    this.destMarkerGroup.visible = false;
    this.add(this.destMarkerGroup);
  }

  private setupMenuShowcase() {
    this.screen = 'menu';
    this.ui.setScreen('menu');
    this.destMarkerGroup.visible = false;
    this.world.setWeather('senin');
    this.world.setTimeOfDay('zi');
    this.spawnPreviewAircraft(this.store.getSelectedAircraft().id);
  }

  private spawnPreviewAircraft(aircraftId: string) {
    const specs =
      AIRCRAFT_CATALOG.find((a) => a.id === aircraftId) ?? this.store.getSelectedAircraft();
    this.aircraftModel?.dispose();
    this.aircraftModel = buildAircraftModel(specs, this.isSoftwareGl);
    this.add(this.aircraftModel.root);

    const otopeni = this.store.getAirport('LROP');
    const pos = airportLocalToWorld(
      otopeni,
      otopeni.apronOffsetLocal[0],
      otopeni.apronOffsetLocal[1],
      new THREE.Vector3()
    );
    pos.y = otopeni.elevation + specs.gearHeight;
    this.aircraftModel.root.position.copy(pos);
    this.aircraftModel.root.rotation.set(0, -THREE.MathUtils.degToRad(otopeni.runwayHeadingDeg - 35), 0);
    this.aircraftModel.cockpitGroup.visible = false;
    this.orbitDist = specs.chaseDistance * 0.92;
  }

  private enterHangar() {
    this.screen = 'hangar';
    this.ui.setScreen('hangar');
    this.orbitYaw = 0.65;
    this.orbitPitch = 0.2;
    this.spawnPreviewAircraft(this.store.getSelectedAircraft().id);
  }

  private handleBuyOrSelect(aircraftId: string) {
    this.audio.playClick();
    if (this.store.isOwned(aircraftId)) {
      this.store.selectAircraft(aircraftId);
      this.ui.showToast('Avion selectat în flotă!');
    } else {
      const res = this.store.buyAircraft(aircraftId);
      if (res.ok) {
        this.audio.playMissionComplete();
        this.ui.showToast('Aeronavă achiziționată cu succes!');
      } else {
        this.ui.showToast(res.reason ?? 'Fonduri insuficiente');
      }
    }
    this.ui.render();
  }

  private startMission(mission: MissionConfig) {
    this.activeMission = mission;
    this.originIcao = mission.originIcao;
    this.destIcao = mission.destinationIcao;
    this.activeWeather = mission.weather;
    this.activeTime = mission.timeOfDay;
    this.launchFlight();
  }

  private startFreeFlight(
    originIcao: string,
    destIcao: string,
    weather: WeatherPreset,
    time: TimeOfDayPreset
  ) {
    this.activeMission = null;
    this.originIcao = originIcao;
    this.destIcao = destIcao;
    this.activeWeather = weather;
    this.activeTime = time;
    this.launchFlight();
  }

  private launchFlight() {
    this.audio.unlock();
    const s = this.store.getSettings();
    this.audio.setAudioConfig(s.audioEnabled, s.audioVolume);

    const specs = this.store.getSelectedAircraft();
    const origin = this.store.getAirport(this.originIcao);
    const dest = this.store.getAirport(this.destIcao);

    this.world.setWeather(this.activeWeather);
    this.world.setTimeOfDay(this.activeTime);

    this.aircraftModel?.dispose();
    this.aircraftModel = buildAircraftModel(specs, this.isSoftwareGl);
    this.add(this.aircraftModel.root);

    this.physics = new FlightPhysics(specs, origin, dest, s.coldAndDarkStart, {
      onTouchdown: (fpm, onRunway, rating) => {
        this.audio.playTouchdown(Math.min(1, Math.abs(fpm) / 800));
        this.cameraShake = Math.min(1.2, Math.abs(fpm) / 550);
        const surfText = onRunway ? 'pe pistă' : 'în afara pistei';
        this.ui.showToast(`${rating} (${Math.round(fpm)} fpm ${surfText})`, 4200);
      },
      onCrash: (reason) => {
        this.audio.playCrash();
        this.cameraShake = 2.0;
        this.screen = 'debrief';
        this.ui.showDebrief({
          success: false,
          title: 'Aeronavă Avariată',
          reason,
          reward: 0,
          baseReward: 0,
          bonusPct: 0,
          landingFpm: null,
          landingRating: 'Impact Critic',
          flightTimeSec: this.physics?.flightTimeSec ?? 0,
        });
      },
      onMissionReadyToComplete: (atGate) => {
        this.completeFlightSuccess(atGate);
      },
    });

    this.cameraMode = 'chase';
    this.cockpitLookYaw = 0;
    this.cockpitLookPitch = 0;
    this.orbitYaw = 0;
    this.orbitPitch = 0.16;
    this.touchThrottle = null;
    this.screen = 'flying';
    this.ui.setFlightContext(this.activeMission, this.destIcao, this.activeWeather, this.activeTime);
    this.ui.setCameraMode('chase');
    this.ui.setScreen('flying');

    if (s.coldAndDarkStart) {
      this.ui.showToast('Apasă [I] sau butonul ENG pentru a porni motoarele!', 4500);
    } else {
      this.ui.showToast('Poziționat pe pistă! Mărește tracțiunea (Shift) pentru decolare.', 4000);
    }
  }

  private completeFlightSuccess(atGate: boolean) {
    if (!this.physics || this.screen !== 'flying') return;
    const t = this.physics.buildTelemetry(this.world.weather);
    const baseReward = this.activeMission ? this.activeMission.reward : 12000;
    const bonusPct = t.scoreBonusPercent + (atGate ? 25 : 0);
    const totalReward = Math.round(baseReward * (1 + bonusPct / 100));

    this.store.recordFlightReward(
      totalReward,
      t.flightTimeSec,
      t.lastLandingFpm,
      Boolean(this.activeMission)
    );
    this.audio.playMissionComplete();
    this.screen = 'debrief';
    this.ui.showDebrief({
      success: true,
      title: this.activeMission ? this.activeMission.title : `Zbor ${this.originIcao} → ${this.destIcao}`,
      reward: totalReward,
      baseReward,
      bonusPct,
      landingFpm: t.lastLandingFpm,
      landingRating: t.lastLandingRating ?? 'Aterizare Sigură',
      flightTimeSec: t.flightTimeSec,
    });
  }

  private restartFlight() {
    this.launchFlight();
  }

  private returnToMenu() {
    this.physics = null;
    this.audio.updateFlightAudio({
      active: false,
      engineType: 'prop',
      n1: 0,
      airspeedKts: 0,
      rainIntensity: 0,
      stallWarning: false,
      isCockpit: false,
    });
    this.setupMenuShowcase();
  }

  private togglePause() {
    if (this.screen === 'flying') {
      this.screen = 'paused';
      this.ui.setScreen('paused');
    } else if (this.screen === 'paused') {
      this.resumeFlight();
    }
  }

  private resumeFlight() {
    if (this.screen === 'paused') {
      this.screen = 'flying';
      this.ui.setScreen('flying');
      this.lastTimeMs = performance.now();
    }
  }

  private cycleCameraMode() {
    this.audio.playClick();
    const order: CameraMode[] = ['chase', 'cockpit', 'orbit'];
    this.cameraMode = order[(order.indexOf(this.cameraMode) + 1) % order.length];
    this.cockpitLookYaw = 0;
    this.cockpitLookPitch = 0;
    if (this.aircraftModel) {
      this.aircraftModel.cockpitGroup.visible = this.cameraMode === 'cockpit';
    }
    this.ui.setCameraMode(this.cameraMode);
  }

  private handleEngineToggle() {
    if (!this.physics) return;
    this.audio.playClick();
    this.physics.toggleEngine();
    if (this.physics.engineStarting) {
      this.ui.showToast('Pornire motoare în curs...', 2200);
    } else if (!this.physics.engineRunning) {
      this.ui.showToast('Motoare oprite', 1800);
    }
  }

  private handleGearToggle() {
    if (!this.physics) return;
    if (this.physics.onGround) {
      this.ui.showToast('Trenul nu poate fi retractat la sol!');
      return;
    }
    this.audio.playGearServo();
    this.physics.toggleGear();
    this.ui.showToast(this.physics.gearDown ? 'Tren de aterizare COBORÂT' : 'Tren de aterizare RETRACTAT');
  }

  private handleFlapsCycle() {
    if (!this.physics) return;
    this.audio.playClick();
    this.physics.cycleFlaps();
    this.ui.showToast(`Flapsuri: ${Math.round(this.physics.flaps * 100)}%`);
  }

  private handleBrakesToggle() {
    if (!this.physics) return;
    this.audio.playClick();
    this.physics.toggleBrakes();
    this.ui.showToast(this.physics.brakes ? 'Frâne cuplate' : 'Frâne eliberate');
  }

  private handleLightsToggle() {
    if (!this.physics) return;
    this.audio.playClick();
    this.physics.toggleLights();
  }

  private executeCockpitAction(action: CockpitAction) {
    if (action === 'engine') this.handleEngineToggle();
    else if (action === 'gear') this.handleGearToggle();
    else if (action === 'flaps') this.handleFlapsCycle();
    else if (action === 'lights') this.handleLightsToggle();
    else if (action === 'brakes') this.handleBrakesToggle();
  }

  private setupInputListeners(canvas: HTMLCanvasElement) {
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keysHeld.add(e.code);

      if (e.code === 'Escape' || e.code === 'KeyP') {
        if (this.screen === 'flying' || this.screen === 'paused') {
          this.togglePause();
        }
        return;
      }

      if (this.screen !== 'flying') return;

      if (e.code === 'KeyC') this.cycleCameraMode();
      else if (e.code === 'KeyI') this.handleEngineToggle();
      else if (e.code === 'KeyG') this.handleGearToggle();
      else if (e.code === 'KeyF') this.handleFlapsCycle();
      else if (e.code === 'KeyB') this.handleBrakesToggle();
      else if (e.code === 'KeyL') this.handleLightsToggle();
    });

    window.addEventListener('keyup', (e) => {
      this.keysHeld.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keysHeld.clear();
      this.isDraggingView = false;
    });

    canvas.addEventListener('pointerdown', (e) => {
      this.audio.unlock();
      this.isDraggingView = true;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragMovedDist = 0;
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.isDraggingView) return;
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragMovedDist += Math.hypot(dx, dy);

      const sens = 0.0048 * this.store.getSettings().cameraSensitivity;
      if (this.screen === 'flying' && this.cameraMode === 'cockpit') {
        this.cockpitLookYaw = THREE.MathUtils.clamp(this.cockpitLookYaw - dx * sens, -1.35, 1.35);
        this.cockpitLookPitch = THREE.MathUtils.clamp(this.cockpitLookPitch - dy * sens, -0.55, 0.75);
      } else {
        this.orbitYaw -= dx * sens;
        this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dy * sens, 0.04, 1.25);
      }
    });

    window.addEventListener('pointerup', (e) => {
      if (
        this.isDraggingView &&
        this.dragMovedDist < 8 &&
        this.screen === 'flying' &&
        this.cameraMode === 'cockpit' &&
        this.aircraftModel
      ) {
        // Raycast 3D interactive cockpit switches
        _ndc.set(
          (e.clientX / window.innerWidth) * 2 - 1,
          -(e.clientY / window.innerHeight) * 2 + 1
        );
        this.raycaster.setFromCamera(_ndc, xb.core.camera);
        const meshes = this.aircraftModel.cockpitButtons.map((b) => b.mesh);
        const hits = this.raycaster.intersectObjects(meshes, false);
        if (hits.length > 0) {
          const action = hits[0].object.userData.cockpitAction as CockpitAction | undefined;
          if (action) this.executeCockpitAction(action);
        }
      }
      this.isDraggingView = false;
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        this.orbitDist = THREE.MathUtils.clamp(this.orbitDist + e.deltaY * 0.015, 8, 70);
      },
      {passive: true}
    );
  }

  private sampleControls(): ControlInputs {
    const inv = this.store.getSettings().invertedPitch ? -1 : 1;
    let pitch = 0;
    if (this.keysHeld.has('KeyS') || this.keysHeld.has('ArrowDown')) pitch += 1;
    if (this.keysHeld.has('KeyW') || this.keysHeld.has('ArrowUp')) pitch -= 1;
    pitch *= inv;
    pitch = THREE.MathUtils.clamp(pitch + this.touchPitch, -1, 1);

    let roll = 0;
    if (this.keysHeld.has('KeyD') || this.keysHeld.has('ArrowRight')) roll += 1;
    if (this.keysHeld.has('KeyA') || this.keysHeld.has('ArrowLeft')) roll -= 1;
    roll = THREE.MathUtils.clamp(roll + this.touchRoll, -1, 1);

    let yaw = 0;
    if (this.keysHeld.has('KeyE') || this.keysHeld.has('Period')) yaw += 1;
    if (this.keysHeld.has('KeyQ') || this.keysHeld.has('Comma')) yaw -= 1;

    let throttleDelta = 0;
    if (
      this.keysHeld.has('ShiftLeft') ||
      this.keysHeld.has('ShiftRight') ||
      this.keysHeld.has('Equal') ||
      this.keysHeld.has('PageUp')
    ) {
      throttleDelta += 1;
    }
    if (
      this.keysHeld.has('ControlLeft') ||
      this.keysHeld.has('ControlRight') ||
      this.keysHeld.has('Minus') ||
      this.keysHeld.has('PageDown')
    ) {
      throttleDelta -= 1;
    }

    if (throttleDelta !== 0) {
      this.touchThrottle = null; // keyboard overrides touch slider smoothly
    }

    return {
      pitch,
      roll,
      yaw,
      throttleDelta,
      throttleTarget: this.touchThrottle,
      brakes: this.keysHeld.has('Space'),
      reverseThrust: this.keysHeld.has('KeyX') || this.touchReverse,
    };
  }

  update() {
    const now = performance.now();
    const rawDt = (now - this.lastTimeMs) / 1000;
    this.lastTimeMs = now;
    const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

    const camera = xb.core.camera;

    if (this.screen === 'menu' || this.screen === 'hangar') {
      if (this.aircraftModel) {
        const focus = this.aircraftModel.root.position;
        if (this.screen === 'menu' && !this.isDraggingView) {
          this.orbitYaw += dt * 0.14;
        }
        const dist = this.screen === 'hangar' ? this.orbitDist : this.aircraftModel.specs.chaseDistance * 1.15;
        const targetPos = _vecA.set(
          focus.x + Math.sin(this.orbitYaw) * Math.cos(this.orbitPitch) * dist,
          focus.y + Math.sin(this.orbitPitch) * dist + 1.5,
          focus.z + Math.cos(this.orbitYaw) * Math.cos(this.orbitPitch) * dist
        );
        camera.position.lerp(targetPos, 1 - Math.exp(-8 * dt));
        camera.lookAt(focus.x, focus.y + 0.8, focus.z);
        this.world.update(dt, camera.position, focus, focus);
      }
      return;
    }

    if (this.screen === 'paused' || this.screen === 'debrief') {
      return;
    }

    if (this.screen === 'flying' && this.physics && this.aircraftModel) {
      const inputs = this.sampleControls();
      const s = this.store.getSettings();
      const telemetry = this.physics.step(dt, inputs, this.world.weather, s.flightAssist);

      this.aircraftModel.root.position.copy(this.physics.position);
      this.aircraftModel.root.quaternion.copy(this.physics.quaternion);
      this.aircraftModel.updateVisuals(
        dt,
        telemetry,
        inputs.pitch,
        inputs.roll,
        inputs.yaw,
        this.destIcao
      );

      // Update Destination 3D Ring Beacon
      const destAp = this.store.getAirport(this.destIcao);
      this.destMarkerGroup.visible = s.hudGuides && telemetry.phase !== 'PARKED';
      if (this.destMarkerGroup.visible) {
        this.destMarkerGroup.position.set(destAp.x, destAp.elevation + 135, destAp.z);
        this.destMarkerGroup.rotation.y += dt * 0.9;
      }

      // Camera Update
      this.cameraShake = Math.max(0, this.cameraShake - dt * 2.8);
      const shakeX = (Math.random() - 0.5) * this.cameraShake * 0.35;
      const shakeY = (Math.random() - 0.5) * this.cameraShake * 0.35;

      if (this.cameraMode === 'cockpit') {
        const [ex, ey, ez] = this.aircraftModel.specs.cockpitEyeOffset;
        _vecA.set(ex + shakeX * 0.2, ey + shakeY * 0.2, ez).applyQuaternion(this.physics.quaternion);
        camera.position.copy(this.physics.position).add(_vecA);
        _eulerA.set(this.cockpitLookPitch, this.cockpitLookYaw, 0, 'YXZ');
        _quatA.setFromEuler(_eulerA);
        camera.quaternion.copy(this.physics.quaternion).multiply(_quatA);
      } else if (this.cameraMode === 'chase') {
        const specs = this.aircraftModel.specs;
        // Chase camera behind aircraft with optional user look offset
        _vecB
          .set(
            Math.sin(this.orbitYaw) * specs.chaseDistance,
            specs.chaseHeight + Math.sin(this.orbitPitch - 0.16) * specs.chaseDistance * 0.5,
            Math.cos(this.orbitYaw) * specs.chaseDistance
          )
          .applyQuaternion(this.physics.quaternion);
        _vecA.copy(this.physics.position).add(_vecB);
        // Prevent camera dipping below terrain
        _vecA.y = Math.max(_vecA.y, this.physics.position.y - 1.5);
        camera.position.lerp(_vecA, 1 - Math.exp(-10 * dt));

        _vecC.set(0, 1.2, -14).applyQuaternion(this.physics.quaternion).add(this.physics.position);
        camera.lookAt(_vecC.x + shakeX, _vecC.y + shakeY, _vecC.z);
      } else {
        // Orbit camera
        const dist = this.orbitDist;
        _vecA.set(
          this.physics.position.x + Math.sin(this.orbitYaw) * Math.cos(this.orbitPitch) * dist,
          this.physics.position.y + Math.sin(this.orbitPitch) * dist + 1.5,
          this.physics.position.z + Math.cos(this.orbitYaw) * Math.cos(this.orbitPitch) * dist
        );
        camera.position.lerp(_vecA, 1 - Math.exp(-12 * dt));
        camera.lookAt(this.physics.position);
      }

      this.world.update(dt, camera.position, this.physics.position, this.physics.position);

      this.audio.updateFlightAudio({
        active: true,
        engineType: this.aircraftModel.specs.engineType,
        n1: telemetry.engineN1,
        airspeedKts: telemetry.airspeedKts,
        rainIntensity: this.world.weather.rainIntensity,
        stallWarning: telemetry.stallWarning,
        isCockpit: this.cameraMode === 'cockpit',
      });

      this.ui.updateTelemetry(telemetry, this.physics.position.x, this.physics.position.z);
    }
  }

  dispose() {
    this.aircraftModel?.dispose();
    this.world?.dispose();
    this.envRenderTarget?.dispose();
  }
}
