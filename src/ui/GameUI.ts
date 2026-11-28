import {
  AIRCRAFT_CATALOG,
  AIRPORTS,
  COASTLINE_X,
  MISSIONS,
  TIME_LABELS,
  WEATHER_LABELS,
  WORLD_SIZE,
} from '../constants.ts';
import {GameStore} from '../state/GameStore.ts';
import {
  CameraMode,
  FlightTelemetry,
  GameScreen,
  MissionConfig,
  TimeOfDayPreset,
  WeatherPreset,
} from '../types.ts';

export interface UIActions {
  onStartMission: (mission: MissionConfig, originIcao?: string, destIcao?: string) => void;
  onStartFreeFlight: (originIcao: string, destIcao: string, weather: WeatherPreset, time: TimeOfDayPreset) => void;
  onEnterHangar: () => void;
  onExitHangar: () => void;
  onPreviewAircraft: (aircraftId: string) => void;
  onBuyOrSelectAircraft: (aircraftId: string) => void;
  onTogglePause: () => void;
  onResume: () => void;
  onRestartFlight: () => void;
  onReturnToMenu: () => void;
  onCycleCamera: () => void;
  onToggleEngine: () => void;
  onToggleGear: () => void;
  onCycleFlaps: () => void;
  onToggleBrakes: () => void;
  onToggleLights: () => void;
  onCompleteAtAirport: () => void;
  onSetWeather: (w: WeatherPreset) => void;
  onSetTimeOfDay: (t: TimeOfDayPreset) => void;
  onSetDestinationAirport: (icao: string) => void;
  onTouchYoke: (pitch: number, roll: number) => void;
  onTouchThrottle: (value: number | null) => void;
  onTouchReverse: (active: boolean) => void;
  onUnlockAudio: () => void;
}

type ModalType = 'none' | 'missions' | 'map' | 'settings' | 'weather';

export class GameUI {
  private root: HTMLElement;
  private screen: GameScreen = 'menu';
  private modal: ModalType = 'none';
  private hangarPreviewId: string;
  private cameraMode: CameraMode = 'chase';
  private freeOrigin = 'LROP';
  private freeDest = 'LRBV';
  private freeWeather: WeatherPreset = 'senin';
  private freeTime: TimeOfDayPreset = 'zi';
  private activeMission: MissionConfig | null = null;
  private currentWeather: WeatherPreset = 'senin';
  private currentTime: TimeOfDayPreset = 'zi';
  private destIcao = 'LRBV';
  private hudCollapsed = false;
  private toastMsg = '';
  private toastTimeout: number | null = null;
  private debriefInfo: {
    success: boolean;
    title: string;
    reason?: string;
    reward: number;
    baseReward: number;
    bonusPct: number;
    landingFpm: number | null;
    landingRating: string | null;
    flightTimeSec: number;
  } | null = null;

  // Live HUD DOM refs for zero-rebuild updates
  private hudEls: {
    spd?: HTMLElement;
    alt?: HTMLElement;
    hdg?: HTMLElement;
    vsi?: HTMLElement;
    phaseTitle?: HTMLElement;
    distLabel?: HTMLElement;
    checklist?: HTMLElement[];
    horizonInner?: HTMLElement;
    toast?: HTMLElement;
    engBtn?: HTMLButtonElement;
    gearBtn?: HTMLButtonElement;
    flapsBtn?: HTMLButtonElement;
    brkBtn?: HTMLButtonElement;
    lightsBtn?: HTMLButtonElement;
    camBtn?: HTMLButtonElement;
    completeBtn?: HTMLButtonElement;
    thrVal?: HTMLElement;
    n1Val?: HTMLElement;
    fuelVal?: HTMLElement;
    windVal?: HTMLElement;
    stallBanner?: HTMLElement;
    throttleFill?: HTMLElement;
    throttleHandle?: HTMLElement;
  } = {};

  private latestTelemetry: FlightTelemetry | null = null;
  private latestPlayerPos = {x: -1000, z: 3200};
  private mapCanvas: HTMLCanvasElement | null = null;

  constructor(
    private store: GameStore,
    private actions: UIActions
  ) {
    this.root = document.getElementById('ui-root') ?? document.body;
    this.hangarPreviewId = store.getSelectedAircraft().id;
    this.store.subscribe(() => {
      if (this.screen !== 'flying') {
        this.render();
      }
    });
    this.render();
  }

  setScreen(screen: GameScreen) {
    this.screen = screen;
    if (screen === 'hangar') {
      this.hangarPreviewId = this.store.getSelectedAircraft().id;
    }
    if (screen !== 'flying') {
      this.modal = 'none';
    }
    this.render();
  }

  setFlightContext(
    mission: MissionConfig | null,
    destIcao: string,
    weather: WeatherPreset,
    time: TimeOfDayPreset
  ) {
    this.activeMission = mission;
    this.destIcao = destIcao;
    this.currentWeather = weather;
    this.currentTime = time;
  }

  setCameraMode(mode: CameraMode) {
    this.cameraMode = mode;
    if (this.screen === 'flying' && this.hudEls.camBtn) {
      const labels: Record<CameraMode, string> = {
        chase: 'Cam: Exterior',
        cockpit: 'Cam: Cockpit',
        orbit: 'Cam: Orbită',
      };
      this.hudEls.camBtn.textContent = labels[mode];
    } else {
      this.render();
    }
  }

  showToast(msg: string, durationMs = 3200) {
    this.toastMsg = msg;
    if (this.toastTimeout) window.clearTimeout(this.toastTimeout);
    if (this.hudEls.toast) {
      this.hudEls.toast.textContent = msg;
      this.hudEls.toast.style.display = 'block';
    }
    this.toastTimeout = window.setTimeout(() => {
      this.toastMsg = '';
      if (this.hudEls.toast) {
        this.hudEls.toast.style.display = 'none';
      }
    }, durationMs);
  }

  showDebrief(info: NonNullable<GameUI['debriefInfo']>) {
    this.debriefInfo = info;
    this.screen = 'debrief';
    this.modal = 'none';
    this.render();
  }

  private shouldShowTouchControls(): boolean {
    const mode = this.store.getSettings().touchControlsMode;
    if (mode === 'on') return true;
    if (mode === 'off') return false;
    return 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  }

  updateTelemetry(t: FlightTelemetry, posX: number, posZ: number) {
    this.latestTelemetry = t;
    this.latestPlayerPos = {x: posX, z: posZ};

    if (this.modal === 'map' && this.mapCanvas) {
      this.drawMapCanvas();
    }

    if (this.screen !== 'flying') return;

    const e = this.hudEls;
    if (e.spd) e.spd.textContent = `${Math.round(t.airspeedKts)} KT`;
    if (e.alt) e.alt.textContent = `${Math.round(t.altitudeM)} M`;
    if (e.hdg) e.hdg.textContent = `${String(Math.round(t.headingDeg)).padStart(3, '0')}°`;
    if (e.vsi) {
      const fpm = Math.round(t.verticalSpeedFpm);
      e.vsi.textContent = `${fpm >= 0 ? '+' : ''}${fpm}`;
      e.vsi.style.color = fpm < -700 ? '#f87171' : '#e2e8f0';
    }
    if (e.distLabel) {
      e.distLabel.textContent = `${this.destIcao} · ${t.distToDestKm.toFixed(1)} km · ${Math.round(t.bearingToDestDeg)}°`;
    }
    if (e.phaseTitle) {
      const phaseNames: Record<string, string> = {
        COLD_DARK: 'Pornire Motoare',
        TAXI: 'Rulare spre Pistă',
        TAKEOFF: 'Decolare',
        CRUISE: 'Zbor de Croazieră',
        APPROACH: 'Apropiere Finală',
        LANDED: 'Aterizat · Rulează la Poartă',
        PARKED: 'Parcat la Poartă',
        CRASHED: 'Accident',
      };
      e.phaseTitle.textContent = phaseNames[t.phase] ?? t.phase;
    }

    // Update 6-step checklist
    if (e.checklist && e.checklist.length === 6) {
      const stepsDone = [
        t.engineRunning,
        t.phase !== 'COLD_DARK' && (t.onRunway || !t.onGround || t.phase === 'LANDED' || t.phase === 'PARKED'),
        t.phase === 'CRUISE' || t.phase === 'APPROACH' || t.phase === 'LANDED' || t.phase === 'PARKED',
        t.distToDestKm < 2.2 && (t.phase === 'APPROACH' || t.phase === 'LANDED' || t.phase === 'PARKED'),
        t.phase === 'LANDED' || t.phase === 'PARKED',
        t.phase === 'PARKED',
      ];
      let firstPending = stepsDone.findIndex((d) => !d);
      if (firstPending === -1) firstPending = 6;
      e.checklist.forEach((row, idx) => {
        row.className = `checklist-row ${stepsDone[idx] ? 'done' : idx === firstPending ? 'active' : ''}`;
      });
    }

    if (e.horizonInner) {
      const clampedPitch = Math.max(-30, Math.min(30, t.pitchDeg));
      e.horizonInner.style.transform = `translateY(${clampedPitch * 1.1}px) rotate(${-t.rollDeg}deg)`;
    }

    if (e.engBtn) {
      e.engBtn.className = `sys-toggle-btn ${t.engineRunning ? 'active' : t.engineStarting ? 'warn' : ''}`;
      e.engBtn.textContent = t.engineStarting ? 'PORNIRE...' : t.engineRunning ? 'ENG ON' : 'ENG OFF';
    }
    if (e.gearBtn) {
      e.gearBtn.className = `sys-toggle-btn ${t.gearDown ? 'active' : ''}`;
      e.gearBtn.textContent = t.gearDown ? 'GEAR DN' : 'GEAR UP';
    }
    if (e.flapsBtn) {
      e.flapsBtn.className = `sys-toggle-btn ${t.flaps > 0 ? 'active' : ''}`;
      e.flapsBtn.textContent = `FLAPS ${Math.round(t.flaps * 100)}%`;
    }
    if (e.brkBtn) {
      e.brkBtn.className = `sys-toggle-btn ${t.brakes ? 'warn' : ''}`;
      e.brkBtn.textContent = t.brakes ? 'BRK ON' : 'BRK OFF';
    }
    if (e.lightsBtn) {
      e.lightsBtn.className = `sys-toggle-btn ${t.lightsOn ? 'active' : ''}`;
      e.lightsBtn.textContent = t.lightsOn ? 'LUMINI ON' : 'LUMINI OFF';
    }

    if (e.completeBtn) {
      const canFinish =
        t.onGround &&
        t.groundSpeedKts < 4 &&
        t.distToDestKm < 1.8 &&
        (t.onRunway || t.onApron || t.inParkingGate) &&
        t.phase === 'LANDED';
      e.completeBtn.style.display = canFinish ? 'inline-flex' : 'none';
      e.completeBtn.textContent = t.inParkingGate
        ? 'Oprește motoarele / Finalizează (+25%)'
        : 'Finalizează pe Pistă';
    }

    if (e.thrVal) e.thrVal.textContent = `${Math.round(t.throttle * 100)}%`;
    if (e.n1Val) e.n1Val.textContent = `${Math.round(t.engineN1)}%`;
    if (e.fuelVal) e.fuelVal.textContent = `${Math.round(t.fuelPercent)}%`;
    if (e.windVal) e.windVal.textContent = `${Math.round(t.windDirDeg)}°/${Math.round(t.windSpeedKts)}kt`;
    if (e.stallBanner) {
      e.stallBanner.style.display = t.stallWarning ? 'block' : 'none';
    }
    if (e.throttleFill && e.throttleHandle) {
      const pct = Math.round(t.throttle * 100);
      e.throttleFill.style.height = `${pct}%`;
      e.throttleHandle.style.bottom = `${pct}%`;
    }
  }

  private fmtMoney(n: number): string {
    return `${n.toLocaleString('ro-RO')} €`;
  }

  render() {
    this.root.innerHTML = '';
    this.hudEls = {};
    this.mapCanvas = null;

    if (this.screen === 'menu') {
      this.renderMenu();
    } else if (this.screen === 'hangar') {
      this.renderHangar();
    } else if (this.screen === 'flying') {
      this.renderHUD();
    } else if (this.screen === 'paused') {
      this.renderHUD();
      this.renderPauseModal();
    } else if (this.screen === 'debrief') {
      this.renderDebriefModal();
    }

    if (this.modal === 'missions') this.renderMissionsModal();
    else if (this.modal === 'map') this.renderMapModal();
    else if (this.modal === 'settings') this.renderSettingsModal();
    else if (this.modal === 'weather') this.renderWeatherModal();
  }

  private renderMenu() {
    const data = this.store.getData();
    const activePlane = this.store.getSelectedAircraft();
    const originAp = this.store.getAirport(this.freeOrigin);

    const wrap = document.createElement('div');
    wrap.className = 'menu-shell';
    wrap.innerHTML = `
      <div class="menu-top-bar">
        <div class="panel-surface pilot-stats-strip interactive">
          <div class="stat-chip">
            <span class="stat-label">Credite Pilot</span>
            <span class="stat-value mono" style="color: #facc15">${this.fmtMoney(data.money)}</span>
          </div>
          <div class="stat-chip">
            <span class="stat-label">Avion Activ</span>
            <span class="stat-value">${activePlane.name}</span>
          </div>
          <div class="stat-chip">
            <span class="stat-label">Misiuni</span>
            <span class="stat-value mono">${data.completedMissionsCount}</span>
          </div>
          <div class="stat-chip">
            <span class="stat-label">Ore Zbor</span>
            <span class="stat-value mono">${(data.totalFlightMinutes / 60).toFixed(1)} h</span>
          </div>
        </div>
        <button id="btn-menu-settings" class="hud-mini-btn interactive">Setări</button>
      </div>

      <div class="menu-left-col interactive">
        <div class="brand-lockup">
          <div style="display:flex;align-items:center;gap:12px;">
            <svg width="48" height="32" viewBox="0 0 48 32" fill="none" aria-hidden="true">
              <path d="M2 20L18 14L44 4L28 19L38 24L24 23L13 28L16 21L2 20Z" fill="#0EA5E9"/>
              <path d="M18 14L44 4L33 14L18 14Z" fill="#FACC15"/>
              <path d="M28 19L38 24L24 23L28 19Z" fill="#DC2626"/>
            </svg>
            <div>
              <div class="brand-subtitle">ROMÂNIA · AVIAȚIE 3D</div>
              <h1 style="margin:0;font-size:34px;font-weight:800;letter-spacing:-0.02em;line-height:1.05;">ROMATA<br/>Flight Simulator</h1>
            </div>
          </div>
          <p style="margin:4px 0 0;font-size:13px;color:#cbd5e1;line-height:1.45;">
            Pilotează aeronave de pasageri, cargo și ușoare între aeroporturile din România. Pornire motoare, rulare, decolare, zbor prin nori și aterizare pe pistă.
          </p>
        </div>

        <div class="menu-nav-grid">
          <button id="btn-quick-flight" class="menu-btn-lg btn-primary">
            <div>
              <div>Decolează Acum (${originAp.icao} → ${this.freeDest})</div>
              <div class="menu-btn-sub" style="color:#e0f2fe">Zbor imediat cu ${activePlane.name}</div>
            </div>
            <span>→</span>
          </button>

          <button id="btn-open-missions" class="menu-btn-lg">
            <div>
              <div>Misiuni Pasageri & Cargo</div>
              <div class="menu-btn-sub">Curse plătite, rute din România & bonusuri meteo</div>
            </div>
            <span>✈</span>
          </button>

          <button id="btn-open-hangar" class="menu-btn-lg">
            <div>
              <div>Hangar & Magazin Avioane</div>
              <div class="menu-btn-sub">${data.ownedAircraftIds.length} / ${AIRCRAFT_CATALOG.length} aeronave în flotă</div>
            </div>
            <span>◈</span>
          </button>

          <button id="btn-open-map" class="menu-btn-lg">
            <div>
              <div>Hartă Aeroporturi & Rute</div>
              <div class="menu-btn-sub">București · Brașov · Cluj · Constanța</div>
            </div>
            <span>⌖</span>
          </button>
        </div>
      </div>

      <div class="controls-hint-bar">
        PC: W/S Cabraj · A/D Ruliu · Shift/Ctrl Tracțiune · I Motoare · G Tren · F Flapsuri · B Frâne · C Cameră · L Lumini | Telefon: Manșă Tactilă
      </div>
    `;

    this.root.appendChild(wrap);

    wrap.querySelector('#btn-quick-flight')?.addEventListener('click', () => {
      this.actions.onUnlockAudio();
      this.actions.onStartFreeFlight(this.freeOrigin, this.freeDest, this.freeWeather, this.freeTime);
    });
    wrap.querySelector('#btn-open-missions')?.addEventListener('click', () => {
      this.actions.onUnlockAudio();
      this.modal = 'missions';
      this.render();
    });
    wrap.querySelector('#btn-open-hangar')?.addEventListener('click', () => {
      this.actions.onUnlockAudio();
      this.actions.onEnterHangar();
    });
    wrap.querySelector('#btn-open-map')?.addEventListener('click', () => {
      this.actions.onUnlockAudio();
      this.modal = 'map';
      this.render();
    });
    wrap.querySelector('#btn-menu-settings')?.addEventListener('click', () => {
      this.actions.onUnlockAudio();
      this.modal = 'settings';
      this.render();
    });
  }

  private renderHangar() {
    const data = this.store.getData();
    const preview =
      AIRCRAFT_CATALOG.find((a) => a.id === this.hangarPreviewId) ?? AIRCRAFT_CATALOG[0];
    const owned = this.store.isOwned(preview.id);
    const selected = data.selectedAircraftId === preview.id;
    const canAfford = data.money >= preview.price;

    const wrap = document.createElement('div');
    wrap.className = 'hangar-shell';

    wrap.innerHTML = `
      <div class="hangar-header">
        <div class="panel-surface interactive" style="padding:10px 16px;display:flex;align-items:center;gap:16px;">
          <button id="btn-hangar-back" style="padding:8px 14px;font-weight:600;">← Meniu</button>
          <div>
            <div style="font-size:11px;color:#38bdf8;text-transform:uppercase;letter-spacing:0.1em;font-weight:700;">HANGAR ROMATA</div>
            <div style="font-size:18px;font-weight:800;">Inspecție & Achiziție Aeronave</div>
          </div>
        </div>
        <div class="panel-surface interactive" style="padding:10px 16px;">
          <span class="stat-label">Credite Disponibile</span>
          <div class="stat-value mono" style="color:#facc15;font-size:18px;">${this.fmtMoney(data.money)}</div>
        </div>
      </div>

      <div class="hangar-bottom interactive">
        <div class="panel-surface aircraft-detail-bar">
          <div style="max-width:520px;">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <span style="font-size:20px;font-weight:800;">${preview.name}</span>
              <span class="mono" style="font-size:12px;padding:2px 8px;border-radius:6px;background:rgba(56,189,248,0.18);color:#38bdf8;">${preview.romataCode}</span>
              <span style="font-size:12px;color:#94a3b8;">${preview.categoryLabel}</span>
            </div>
            <p style="margin:6px 0 0;font-size:13px;color:#cbd5e1;line-height:1.4;">${preview.description}</p>
          </div>

          <div style="display:flex;gap:16px;flex-wrap:wrap;">
            <div class="stat-chip"><span class="stat-label">Viteză Max</span><span class="stat-value mono">${preview.maxSpeedKts} KT</span></div>
            <div class="stat-chip"><span class="stat-label">Pasageri</span><span class="stat-value mono">${preview.passengers}</span></div>
            <div class="stat-chip"><span class="stat-label">Marfă</span><span class="stat-value mono">${preview.cargoKg.toLocaleString('ro-RO')} kg</span></div>
          </div>

          <div style="display:flex;gap:10px;align-items:center;">
            ${
              owned
                ? `<button id="btn-hangar-action" class="${selected ? 'btn-success' : 'btn-primary'}" style="padding:12px 20px;">${selected ? '✓ Selectat' : 'Selectează Avionul'}</button>`
                : `<button id="btn-hangar-action" class="btn-gold" style="padding:12px 20px;" ${canAfford ? '' : 'disabled'}>Cumpără · ${this.fmtMoney(preview.price)}</button>`
            }
            ${
              owned
                ? `<button id="btn-hangar-fly" class="btn-primary" style="padding:12px 18px;">Zboară →</button>`
                : ''
            }
          </div>
        </div>

        <div class="hangar-cards-row" id="hangar-cards-row"></div>
      </div>
    `;

    const row = wrap.querySelector('#hangar-cards-row')!;
    for (const a of AIRCRAFT_CATALOG) {
      const isOwn = this.store.isOwned(a.id);
      const isAct = data.selectedAircraftId === a.id;
      const isPrev = a.id === preview.id;
      const card = document.createElement('div');
      card.className = `aircraft-card ${isPrev ? 'selected' : ''}`;
      card.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="font-size:11px;text-transform:uppercase;color:#38bdf8;font-weight:700;">${a.category}</span>
          <span class="mono" style="font-size:11px;color:${isAct ? '#4ade80' : isOwn ? '#cbd5e1' : '#facc15'};">
            ${isAct ? 'ACTIV' : isOwn ? 'DEȚINUT' : this.fmtMoney(a.price)}
          </span>
        </div>
        <div style="font-weight:700;font-size:15px;">${a.name}</div>
        <div class="mono" style="font-size:12px;color:#94a3b8;">${a.maxSpeedKts} kt · ${a.passengers} pax · ${a.cargoKg} kg</div>
      `;
      card.addEventListener('click', () => {
        this.hangarPreviewId = a.id;
        this.actions.onPreviewAircraft(a.id);
        this.render();
      });
      row.appendChild(card);
    }

    this.root.appendChild(wrap);

    wrap.querySelector('#btn-hangar-back')?.addEventListener('click', () => {
      this.actions.onExitHangar();
    });
    wrap.querySelector('#btn-hangar-action')?.addEventListener('click', () => {
      this.actions.onBuyOrSelectAircraft(preview.id);
    });
    wrap.querySelector('#btn-hangar-fly')?.addEventListener('click', () => {
      this.actions.onBuyOrSelectAircraft(preview.id);
      this.actions.onStartFreeFlight(this.freeOrigin, this.freeDest, this.freeWeather, this.freeTime);
    });
  }

  private renderHUD() {
    const showTouch = this.shouldShowTouchControls();
    const wrap = document.createElement('div');
    wrap.className = 'hud-shell';

    const camLabels: Record<CameraMode, string> = {
      chase: 'Cam: Exterior',
      cockpit: 'Cam: Cockpit',
      orbit: 'Cam: Orbită',
    };

    wrap.innerHTML = `
      <div class="hud-top-row">
        <div class="panel-surface hud-mission-box interactive">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span id="hud-phase" style="font-size:12px;font-weight:800;color:#38bdf8;text-transform:uppercase;">Pornire Motoare</span>
          </div>
          ${
            this.activeMission
              ? `<div style="font-size:11px;color:#cbd5e1;font-weight:600;">${this.activeMission.title}</div>`
              : `<div style="font-size:11px;color:#94a3b8;">Zbor Liber · ${WEATHER_LABELS[this.currentWeather]}</div>`
          }
          <div id="hud-dist" class="mono" style="font-size:12px;color:#e2e8f0;">${this.destIcao} · 0.0 km</div>
          <div style="display:flex;flex-direction:column;gap:2px;" id="hud-checklist">
            <div class="checklist-row">1. Pornire motoare (I)</div>
            <div class="checklist-row">2. Rulare spre pistă</div>
            <div class="checklist-row">3. Decolare</div>
            <div class="checklist-row">4. Zbor spre ${this.destIcao}</div>
            <div class="checklist-row">5. Aterizare pe pistă</div>
            <div class="checklist-row">6. Parcare la poartă & Oprire (I)</div>
          </div>
          <button id="btn-complete-flight" class="btn-gold" style="display:none;padding:7px 10px;font-size:12px;margin-top:4px;">Finalizează</button>
        </div>

        <div class="hud-telemetry-cluster">
          <div class="hud-toolbar interactive">
            <button id="btn-hud-cam" class="hud-mini-btn">${camLabels[this.cameraMode]}</button>
            <button id="btn-hud-map" class="hud-mini-btn">Hartă</button>
            <button id="btn-hud-weather" class="hud-mini-btn">Vreme / Timp</button>
            <button id="btn-hud-pause" class="hud-mini-btn">Pauză</button>
          </div>
          <div class="panel-surface hud-gauges-strip">
            <div class="hud-gauge-item">
              <span class="stat-label">Viteză</span>
              <span id="hud-spd" class="stat-value mono">0 KT</span>
            </div>
            <div class="hud-gauge-item">
              <span class="stat-label">Alt</span>
              <span id="hud-alt" class="stat-value mono">0 M</span>
            </div>
            <div class="hud-gauge-item">
              <span class="stat-label">Cap</span>
              <span id="hud-hdg" class="stat-value mono">000°</span>
            </div>
            <div class="hud-gauge-item">
              <span class="stat-label">VSI</span>
              <span id="hud-vsi" class="stat-value mono">0</span>
            </div>
          </div>
        </div>
      </div>

      <div class="hud-center-reticle">
        <div id="hud-stall" style="display:none;padding:6px 14px;border-radius:8px;background:#b91c1c;color:#fff;font-weight:800;font-size:14px;">⚠ STALL · VITEZĂ MICĂ!</div>
        ${
          this.store.getSettings().hudGuides && this.cameraMode !== 'cockpit'
            ? `<div style="width:92px;height:92px;overflow:hidden;border-radius:50%;border:1px solid rgba(255,255,255,0.22);display:flex;align-items:center;justify-content:center;opacity:0.65;">
                <div id="hud-horizon-inner" style="width:140px;height:2px;background:rgba(56,189,248,0.85);position:relative;">
                  <div style="position:absolute;left:50%;top:-4px;width:10px;height:10px;border:2px solid #facc15;border-radius:50%;transform:translateX(-50%);"></div>
                </div>
              </div>`
            : ''
        }
        <div id="hud-toast" class="hud-toast" style="display:${this.toastMsg ? 'block' : 'none'}">${this.toastMsg}</div>
        ${
          this.cameraMode === 'cockpit'
            ? `<div style="font-size:11px;color:#cbd5e1;background:rgba(10,16,28,0.75);padding:3px 10px;border-radius:999px;">Cockpit Interactiv · Apasă direct pe switch-urile 3D din bord</div>`
            : ''
        }
      </div>

      <div class="hud-bottom-area">
        ${
          showTouch
            ? `<div id="touch-yoke" class="touch-yoke-zone interactive">
                <div id="touch-yoke-knob" class="touch-yoke-knob"></div>
              </div>`
            : '<div></div>'
        }

        <div class="panel-surface hud-systems-dock interactive" style="${this.hudCollapsed ? 'padding:6px 12px;' : ''}">
          ${
            this.hudCollapsed
              ? `<button id="btn-toggle-dock" class="hud-mini-btn">▴ Arată Instrumente</button>`
              : `
                <button id="btn-sys-eng" class="sys-toggle-btn">ENG OFF</button>
                <button id="btn-sys-gear" class="sys-toggle-btn">GEAR DN</button>
                <button id="btn-sys-flaps" class="sys-toggle-btn">FLAPS 0%</button>
                <button id="btn-sys-brk" class="sys-toggle-btn">BRK ON</button>
                <button id="btn-sys-lights" class="sys-toggle-btn">LUMINI ON</button>
                <div class="mono" style="font-size:11px;color:#94a3b8;display:flex;gap:10px;padding:0 6px;">
                  <span>THR <strong id="hud-thr" style="color:#f1f5f9">0%</strong></span>
                  <span>N1 <strong id="hud-n1" style="color:#f1f5f9">0%</strong></span>
                  <span>FUEL <strong id="hud-fuel" style="color:#34d399">100%</strong></span>
                  <span>VÂNT <strong id="hud-wind" style="color:#38bdf8">0°/0kt</strong></span>
                </div>
                <button id="btn-toggle-dock" class="hud-mini-btn" title="Ascunde bara">▾</button>
              `
          }
        </div>

        ${
          showTouch
            ? `<div class="panel-surface touch-throttle-wrap interactive">
                <span class="stat-label" style="font-size:10px;">TRACȚIUNE</span>
                <div id="touch-throttle-track" class="touch-throttle-track">
                  <div id="touch-throttle-fill" class="touch-throttle-fill" style="height:0%"></div>
                  <div id="touch-throttle-handle" class="touch-throttle-handle" style="bottom:0%"></div>
                </div>
                <button id="btn-touch-rev" class="hud-mini-btn" style="font-size:10px;padding:5px 8px;">REV</button>
              </div>`
            : '<div></div>'
        }
      </div>
    `;

    this.root.appendChild(wrap);

    // Cache live HUD elements
    this.hudEls = {
      spd: wrap.querySelector('#hud-spd') as HTMLElement,
      alt: wrap.querySelector('#hud-alt') as HTMLElement,
      hdg: wrap.querySelector('#hud-hdg') as HTMLElement,
      vsi: wrap.querySelector('#hud-vsi') as HTMLElement,
      phaseTitle: wrap.querySelector('#hud-phase') as HTMLElement,
      distLabel: wrap.querySelector('#hud-dist') as HTMLElement,
      checklist: Array.from(wrap.querySelectorAll('#hud-checklist .checklist-row')) as HTMLElement[],
      horizonInner: wrap.querySelector('#hud-horizon-inner') as HTMLElement | undefined,
      toast: wrap.querySelector('#hud-toast') as HTMLElement,
      engBtn: wrap.querySelector('#btn-sys-eng') as HTMLButtonElement | undefined,
      gearBtn: wrap.querySelector('#btn-sys-gear') as HTMLButtonElement | undefined,
      flapsBtn: wrap.querySelector('#btn-sys-flaps') as HTMLButtonElement | undefined,
      brkBtn: wrap.querySelector('#btn-sys-brk') as HTMLButtonElement | undefined,
      lightsBtn: wrap.querySelector('#btn-sys-lights') as HTMLButtonElement | undefined,
      camBtn: wrap.querySelector('#btn-hud-cam') as HTMLButtonElement,
      completeBtn: wrap.querySelector('#btn-complete-flight') as HTMLButtonElement,
      thrVal: wrap.querySelector('#hud-thr') as HTMLElement | undefined,
      n1Val: wrap.querySelector('#hud-n1') as HTMLElement | undefined,
      fuelVal: wrap.querySelector('#hud-fuel') as HTMLElement | undefined,
      windVal: wrap.querySelector('#hud-wind') as HTMLElement | undefined,
      stallBanner: wrap.querySelector('#hud-stall') as HTMLElement,
      throttleFill: wrap.querySelector('#touch-throttle-fill') as HTMLElement | undefined,
      throttleHandle: wrap.querySelector('#touch-throttle-handle') as HTMLElement | undefined,
    };

    // Wire HUD buttons
    wrap.querySelector('#btn-hud-cam')?.addEventListener('click', () => this.actions.onCycleCamera());
    wrap.querySelector('#btn-hud-map')?.addEventListener('click', () => {
      this.modal = 'map';
      this.render();
    });
    wrap.querySelector('#btn-hud-weather')?.addEventListener('click', () => {
      this.modal = 'weather';
      this.render();
    });
    wrap.querySelector('#btn-hud-pause')?.addEventListener('click', () => this.actions.onTogglePause());
    wrap.querySelector('#btn-complete-flight')?.addEventListener('click', () =>
      this.actions.onCompleteAtAirport()
    );
    wrap.querySelector('#btn-toggle-dock')?.addEventListener('click', () => {
      this.hudCollapsed = !this.hudCollapsed;
      this.render();
    });

    this.hudEls.engBtn?.addEventListener('click', () => this.actions.onToggleEngine());
    this.hudEls.gearBtn?.addEventListener('click', () => this.actions.onToggleGear());
    this.hudEls.flapsBtn?.addEventListener('click', () => this.actions.onCycleFlaps());
    this.hudEls.brkBtn?.addEventListener('click', () => this.actions.onToggleBrakes());
    this.hudEls.lightsBtn?.addEventListener('click', () => this.actions.onToggleLights());

    // Mobile Virtual Yoke wiring
    const yokeZone = wrap.querySelector('#touch-yoke') as HTMLElement | null;
    const yokeKnob = wrap.querySelector('#touch-yoke-knob') as HTMLElement | null;
    if (yokeZone && yokeKnob) {
      let activePtr: number | null = null;
      const updateYoke = (clientX: number, clientY: number) => {
        const rect = yokeZone.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const maxR = rect.width * 0.38;
        let dx = clientX - cx;
        let dy = clientY - cy;
        const dist = Math.hypot(dx, dy);
        if (dist > maxR) {
          dx = (dx / dist) * maxR;
          dy = (dy / dist) * maxR;
        }
        yokeKnob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
        const roll = dx / maxR;
        const pitch = dy / maxR; // Pull down (dy > 0) = nose up (+pitch)
        this.actions.onTouchYoke(pitch, roll);
      };
      yokeZone.addEventListener('pointerdown', (ev) => {
        activePtr = ev.pointerId;
        yokeZone.setPointerCapture(ev.pointerId);
        updateYoke(ev.clientX, ev.clientY);
      });
      yokeZone.addEventListener('pointermove', (ev) => {
        if (activePtr === ev.pointerId) updateYoke(ev.clientX, ev.clientY);
      });
      const resetYoke = (ev: PointerEvent) => {
        if (activePtr !== ev.pointerId) return;
        activePtr = null;
        yokeKnob.style.transform = 'translate(-50%, -50%)';
        this.actions.onTouchYoke(0, 0);
      };
      yokeZone.addEventListener('pointerup', resetYoke);
      yokeZone.addEventListener('pointercancel', resetYoke);
    }

    // Mobile Throttle Slider wiring
    const thrTrack = wrap.querySelector('#touch-throttle-track') as HTMLElement | null;
    if (thrTrack) {
      let thrPtr: number | null = null;
      const updateThr = (clientY: number) => {
        const rect = thrTrack.getBoundingClientRect();
        const norm = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
        this.actions.onTouchThrottle(norm);
      };
      thrTrack.addEventListener('pointerdown', (ev) => {
        thrPtr = ev.pointerId;
        thrTrack.setPointerCapture(ev.pointerId);
        updateThr(ev.clientY);
      });
      thrTrack.addEventListener('pointermove', (ev) => {
        if (thrPtr === ev.pointerId) updateThr(ev.clientY);
      });
      const endThr = (ev: PointerEvent) => {
        if (thrPtr === ev.pointerId) thrPtr = null;
      };
      thrTrack.addEventListener('pointerup', endThr);
      thrTrack.addEventListener('pointercancel', endThr);
    }

    const revBtn = wrap.querySelector('#btn-touch-rev');
    if (revBtn) {
      revBtn.addEventListener('pointerdown', () => this.actions.onTouchReverse(true));
      revBtn.addEventListener('pointerup', () => this.actions.onTouchReverse(false));
      revBtn.addEventListener('pointercancel', () => this.actions.onTouchReverse(false));
    }

    if (this.latestTelemetry) {
      this.updateTelemetry(this.latestTelemetry, this.latestPlayerPos.x, this.latestPlayerPos.z);
    }
  }

  private renderMissionsModal() {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';

    const activePlane = this.store.getSelectedAircraft();
    card.innerHTML = `
      <div class="modal-header">
        <div>
          <div style="font-size:11px;color:#38bdf8;font-weight:700;text-transform:uppercase;">DISPECERAT ROMATA</div>
          <h2 style="margin:2px 0 0;font-size:20px;">Misiuni Pasageri, Cargo & Zbor Liber</h2>
        </div>
        <button id="btn-close-modal" style="padding:8px 14px;">✕ Închide</button>
      </div>

      <div style="padding:12px;border-radius:12px;background:rgba(14,165,233,0.1);border:1px solid rgba(56,189,248,0.3);display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;">
        <div style="font-size:13px;"><strong>Zbor Liber Personalizat</strong> · Avion: ${activePlane.name}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <select id="free-origin" style="padding:6px 8px;border-radius:8px;background:#0f172a;color:#fff;border:1px solid var(--border-subtle);">
            ${AIRPORTS.map((a) => `<option value="${a.icao}" ${a.icao === this.freeOrigin ? 'selected' : ''}>Plecare: ${a.icao} (${a.city})</option>`).join('')}
          </select>
          <select id="free-dest" style="padding:6px 8px;border-radius:8px;background:#0f172a;color:#fff;border:1px solid var(--border-subtle);">
            ${AIRPORTS.map((a) => `<option value="${a.icao}" ${a.icao === this.freeDest ? 'selected' : ''}>Dest: ${a.icao} (${a.city})</option>`).join('')}
          </select>
          <select id="free-weather" style="padding:6px 8px;border-radius:8px;background:#0f172a;color:#fff;border:1px solid var(--border-subtle);">
            ${Object.entries(WEATHER_LABELS).map(([k, v]) => `<option value="${k}" ${k === this.freeWeather ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
          <select id="free-time" style="padding:6px 8px;border-radius:8px;background:#0f172a;color:#fff;border:1px solid var(--border-subtle);">
            ${Object.entries(TIME_LABELS).map(([k, v]) => `<option value="${k}" ${k === this.freeTime ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
          <button id="btn-launch-free" class="btn-primary" style="padding:8px 14px;">Pornește Zbor Liber</button>
        </div>
      </div>

      <div class="mission-list" id="missions-grid"></div>
    `;

    const grid = card.querySelector('#missions-grid')!;
    for (const m of MISSIONS) {
      const item = document.createElement('div');
      item.className = 'mission-item';
      const badgeColor = m.type === 'cargo' ? '#f59e0b' : '#38bdf8';
      item.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="font-size:11px;font-weight:700;text-transform:uppercase;color:${badgeColor};">${m.type === 'cargo' ? 'TRANSPORT MARFĂ' : 'ZBOR PASAGERI'}</span>
          <span class="mono" style="font-weight:700;color:#facc15;">+${this.fmtMoney(m.reward)}</span>
        </div>
        <div style="font-weight:700;font-size:15px;">${m.title}</div>
        <div style="font-size:12px;color:#cbd5e1;line-height:1.4;">${m.briefing}</div>
        <div class="mono" style="font-size:11px;color:#94a3b8;">
          ${m.originIcao} → ${m.destinationIcao} · ${m.distanceKm.toFixed(1)} km · ${WEATHER_LABELS[m.weather]} · ${TIME_LABELS[m.timeOfDay]}
        </div>
        <button class="btn-primary" style="padding:9px 12px;margin-top:auto;">Acceptă & Decolează →</button>
      `;
      item.querySelector('button')?.addEventListener('click', () => {
        this.modal = 'none';
        this.actions.onStartMission(m);
      });
      grid.appendChild(item);
    }

    backdrop.appendChild(card);
    this.root.appendChild(backdrop);

    card.querySelector('#btn-close-modal')?.addEventListener('click', () => {
      this.modal = 'none';
      this.render();
    });
    card.querySelector('#free-origin')?.addEventListener('change', (e) => {
      this.freeOrigin = (e.target as HTMLSelectElement).value;
    });
    card.querySelector('#free-dest')?.addEventListener('change', (e) => {
      this.freeDest = (e.target as HTMLSelectElement).value;
    });
    card.querySelector('#free-weather')?.addEventListener('change', (e) => {
      this.freeWeather = (e.target as HTMLSelectElement).value as WeatherPreset;
    });
    card.querySelector('#free-time')?.addEventListener('change', (e) => {
      this.freeTime = (e.target as HTMLSelectElement).value as TimeOfDayPreset;
    });
    card.querySelector('#btn-launch-free')?.addEventListener('click', () => {
      this.modal = 'none';
      this.actions.onStartFreeFlight(this.freeOrigin, this.freeDest, this.freeWeather, this.freeTime);
    });
  }

  private renderMapModal() {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';

    card.innerHTML = `
      <div class="modal-header">
        <div>
          <div style="font-size:11px;color:#38bdf8;font-weight:700;text-transform:uppercase;">NAVIGAȚIE & RADAR</div>
          <h2 style="margin:2px 0 0;font-size:20px;">Hartă Aeroporturi România</h2>
        </div>
        <button id="btn-close-map" style="padding:8px 14px;">✕ Închide</button>
      </div>
      <div style="display:flex;gap:16px;flex-wrap:wrap;align-items:flex-start;">
        <canvas id="aviation-map-canvas" width="460" height="380" style="width:100%;max-width:460px;height:auto;border-radius:12px;border:1px solid var(--border-subtle);background:#07111f;cursor:crosshair;"></canvas>
        <div style="flex:1;min-width:220px;display:flex;flex-direction:column;gap:8px;" id="map-airport-list"></div>
      </div>
    `;

    const list = card.querySelector('#map-airport-list')!;
    for (const ap of AIRPORTS) {
      const isDest = ap.icao === (this.screen === 'flying' ? this.destIcao : this.freeDest);
      const isOrig = ap.icao === this.freeOrigin;
      const box = document.createElement('div');
      box.style.cssText = `padding:10px 12px;border-radius:10px;border:1px solid ${isDest ? '#38bdf8' : 'var(--border-subtle)'};background:rgba(20,30,52,0.8);`;
      box.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>${ap.icao} · ${ap.city}</strong>
          <span class="mono" style="font-size:11px;color:#94a3b8;">RWY ${String(Math.round(ap.runwayHeadingDeg / 10)).padStart(2, '0')} · ${ap.elevation}m</span>
        </div>
        <div style="font-size:12px;color:#cbd5e1;margin:3px 0 8px;">${ap.region} · Pistă ${ap.runwayLength}m</div>
        <div style="display:flex;gap:6px;">
          ${
            this.screen === 'flying'
              ? `<button class="btn-set-dest ${isDest ? 'btn-primary' : ''}" style="padding:5px 10px;font-size:11px;flex:1;">${isDest ? '✓ Destinație Activă' : 'Setează Destinație GPS'}</button>`
              : `<button class="btn-set-orig ${isOrig ? 'btn-success' : ''}" style="padding:5px 8px;font-size:11px;flex:1;">Plecare</button>
                 <button class="btn-set-dest ${isDest ? 'btn-primary' : ''}" style="padding:5px 8px;font-size:11px;flex:1;">Destinație</button>`
          }
        </div>
      `;
      box.querySelector('.btn-set-orig')?.addEventListener('click', () => {
        this.freeOrigin = ap.icao;
        this.render();
      });
      box.querySelector('.btn-set-dest')?.addEventListener('click', () => {
        if (this.screen === 'flying') {
          this.destIcao = ap.icao;
          this.actions.onSetDestinationAirport(ap.icao);
        } else {
          this.freeDest = ap.icao;
        }
        this.render();
      });
      list.appendChild(box);
    }

    backdrop.appendChild(card);
    this.root.appendChild(backdrop);

    this.mapCanvas = card.querySelector('#aviation-map-canvas') as HTMLCanvasElement;
    this.drawMapCanvas();

    card.querySelector('#btn-close-map')?.addEventListener('click', () => {
      this.modal = 'none';
      this.render();
    });
  }

  private drawMapCanvas() {
    const canvas = this.mapCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const toMapX = (wx: number) => ((wx + WORLD_SIZE * 0.5) / WORLD_SIZE) * w;
    const toMapY = (wz: number) => ((wz + WORLD_SIZE * 0.5) / WORLD_SIZE) * h;

    // Land & Black Sea
    ctx.fillStyle = '#0f231d';
    ctx.fillRect(0, 0, w, h);

    const seaX = toMapX(COASTLINE_X);
    ctx.fillStyle = '#0a2e4d';
    ctx.fillRect(seaX, 0, w - seaX, h);

    // Subtle Grid
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 6; i++) {
      ctx.beginPath();
      ctx.moveTo((w / 6) * i, 0);
      ctx.lineTo((w / 6) * i, h);
      ctx.moveTo(0, (h / 6) * i);
      ctx.lineTo(w, (h / 6) * i);
      ctx.stroke();
    }

    // Carpathian mountain contour shading
    ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.beginPath();
    ctx.ellipse(w * 0.36, h * 0.42, w * 0.22, h * 0.12, -0.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(203, 213, 225, 0.35)';
    ctx.font = '11px sans-serif';
    ctx.fillText('MUNȚII CARPAȚI', w * 0.27, h * 0.41);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.fillText('MAREA NEAGRĂ', seaX + 8, h * 0.55);

    // Route Line
    const origAp = AIRPORTS.find((a) => a.icao === this.freeOrigin) ?? AIRPORTS[0];
    const destAp =
      AIRPORTS.find((a) => a.icao === (this.screen === 'flying' ? this.destIcao : this.freeDest)) ??
      AIRPORTS[1];

    const startX = this.screen === 'flying' ? toMapX(this.latestPlayerPos.x) : toMapX(origAp.x);
    const startY = this.screen === 'flying' ? toMapY(this.latestPlayerPos.z) : toMapY(origAp.z);
    ctx.save();
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = '#e879f9';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(toMapX(destAp.x), toMapY(destAp.z));
    ctx.stroke();
    ctx.restore();

    // Airports
    for (const ap of AIRPORTS) {
      const mx = toMapX(ap.x);
      const my = toMapY(ap.z);
      const isDest = ap.icao === destAp.icao;

      // Runway orientation line
      const rad = (ap.runwayHeadingDeg * Math.PI) / 180;
      ctx.strokeStyle = isDest ? '#38bdf8' : '#f8fafc';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(mx - Math.sin(rad) * 10, my + Math.cos(rad) * 10);
      ctx.lineTo(mx + Math.sin(rad) * 10, my - Math.cos(rad) * 10);
      ctx.stroke();

      ctx.fillStyle = isDest ? '#38bdf8' : '#facc15';
      ctx.beginPath();
      ctx.arc(mx, my, 4.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 12px monospace';
      ctx.fillText(`${ap.icao}`, mx + 8, my - 4);
      ctx.font = '10px sans-serif';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(ap.city, mx + 8, my + 8);
    }

    // Live Aircraft Marker
    if (this.screen === 'flying' && this.latestTelemetry) {
      const px = toMapX(this.latestPlayerPos.x);
      const py = toMapY(this.latestPlayerPos.z);
      const hdgRad = (this.latestTelemetry.headingDeg * Math.PI) / 180;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(hdgRad);
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.lineTo(7, 7);
      ctx.lineTo(0, 3);
      ctx.lineTo(-7, 7);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  private renderWeatherModal() {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';
    card.style.maxWidth = '540px';

    card.innerHTML = `
      <div class="modal-header">
        <h2 style="margin:0;font-size:19px;">Vreme Dinamică & Ciclu Zi/Noapte</h2>
        <button id="btn-close-weather" style="padding:7px 12px;">✕</button>
      </div>
      <div>
        <div class="stat-label" style="margin-bottom:8px;">Condiții Meteo (Nori 3D, Ploaie, Vânt)</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          ${Object.entries(WEATHER_LABELS)
            .map(
              ([k, label]) =>
                `<button class="btn-w ${this.currentWeather === k ? 'btn-primary' : ''}" data-w="${k}" style="padding:10px;">${label}</button>`
            )
            .join('')}
        </div>
      </div>
      <div>
        <div class="stat-label" style="margin-bottom:8px;">Momentul Zilei</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;">
          ${Object.entries(TIME_LABELS)
            .map(
              ([k, label]) =>
                `<button class="btn-t ${this.currentTime === k ? 'btn-primary' : ''}" data-t="${k}" style="padding:10px;">${label}</button>`
            )
            .join('')}
        </div>
      </div>
    `;

    backdrop.appendChild(card);
    this.root.appendChild(backdrop);

    card.querySelector('#btn-close-weather')?.addEventListener('click', () => {
      this.modal = 'none';
      this.render();
    });
    card.querySelectorAll('.btn-w').forEach((btn) => {
      btn.addEventListener('click', () => {
        const w = (btn as HTMLElement).dataset.w as WeatherPreset;
        this.currentWeather = w;
        this.actions.onSetWeather(w);
        this.render();
      });
    });
    card.querySelectorAll('.btn-t').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = (btn as HTMLElement).dataset.t as TimeOfDayPreset;
        this.currentTime = t;
        this.actions.onSetTimeOfDay(t);
        this.render();
      });
    });
  }

  private renderSettingsModal() {
    const s = this.store.getSettings();
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';

    card.innerHTML = `
      <div class="modal-header">
        <div>
          <div style="font-size:11px;color:#38bdf8;font-weight:700;text-transform:uppercase;">PREFERINȚE SIMULATOR</div>
          <h2 style="margin:2px 0 0;font-size:20px;">Setări Zbor, Controale & Grafică</h2>
        </div>
        <button id="btn-close-settings" style="padding:8px 14px;">✕ Închide</button>
      </div>
      <div class="settings-grid">
        <label class="setting-row">
          <span>Pornire Cold & Dark la Poartă</span>
          <input type="checkbox" id="set-cold" ${s.coldAndDarkStart ? 'checked' : ''}/>
        </label>
        <label class="setting-row">
          <span>Asistență Stabilitate Zbor</span>
          <input type="checkbox" id="set-assist" ${s.flightAssist ? 'checked' : ''}/>
        </label>
        <label class="setting-row">
          <span>Inversare Cabraj (Axa Y)</span>
          <input type="checkbox" id="set-inv" ${s.invertedPitch ? 'checked' : ''}/>
        </label>
        <label class="setting-row">
          <span>Ghidaj Orizont HUD</span>
          <input type="checkbox" id="set-hud" ${s.hudGuides ? 'checked' : ''}/>
        </label>
        <label class="setting-row">
          <span>Sunet Motoare & Efecte</span>
          <input type="checkbox" id="set-audio" ${s.audioEnabled ? 'checked' : ''}/>
        </label>
        <label class="setting-row">
          <span>Volum Audio (${Math.round(s.audioVolume * 100)}%)</span>
          <input type="range" id="set-vol" min="0" max="1" step="0.05" value="${s.audioVolume}"/>
        </label>
        <label class="setting-row">
          <span>Controale Tactile (Telefon)</span>
          <select id="set-touch">
            <option value="auto" ${s.touchControlsMode === 'auto' ? 'selected' : ''}>Automat</option>
            <option value="on" ${s.touchControlsMode === 'on' ? 'selected' : ''}>Pornite Mereu</option>
            <option value="off" ${s.touchControlsMode === 'off' ? 'selected' : ''}>Oprite</option>
          </select>
        </label>
        <label class="setting-row">
          <span>Calitate Grafică 3D</span>
          <select id="set-gfx">
            <option value="low" ${s.graphicsQuality === 'low' ? 'selected' : ''}>Scăzută</option>
            <option value="medium" ${s.graphicsQuality === 'medium' ? 'selected' : ''}>Medie</option>
            <option value="high" ${s.graphicsQuality === 'high' ? 'selected' : ''}>Înaltă</option>
          </select>
        </label>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;padding-top:8px;border-top:1px solid var(--border-subtle);">
        <button id="btn-reset-save" class="btn-danger" style="padding:8px 14px;font-size:12px;">Resetează Progresul Carierei</button>
        <button id="btn-save-ok" class="btn-primary" style="padding:9px 18px;">Salvează & Continuă</button>
      </div>
    `;

    backdrop.appendChild(card);
    this.root.appendChild(backdrop);

    const close = () => {
      this.modal = 'none';
      this.render();
    };
    card.querySelector('#btn-close-settings')?.addEventListener('click', close);
    card.querySelector('#btn-save-ok')?.addEventListener('click', close);

    card.querySelector('#set-cold')?.addEventListener('change', (e) =>
      this.store.updateSettings({coldAndDarkStart: (e.target as HTMLInputElement).checked})
    );
    card.querySelector('#set-assist')?.addEventListener('change', (e) =>
      this.store.updateSettings({flightAssist: (e.target as HTMLInputElement).checked})
    );
    card.querySelector('#set-inv')?.addEventListener('change', (e) =>
      this.store.updateSettings({invertedPitch: (e.target as HTMLInputElement).checked})
    );
    card.querySelector('#set-hud')?.addEventListener('change', (e) =>
      this.store.updateSettings({hudGuides: (e.target as HTMLInputElement).checked})
    );
    card.querySelector('#set-audio')?.addEventListener('change', (e) =>
      this.store.updateSettings({audioEnabled: (e.target as HTMLInputElement).checked})
    );
    card.querySelector('#set-vol')?.addEventListener('input', (e) =>
      this.store.updateSettings({audioVolume: parseFloat((e.target as HTMLInputElement).value)})
    );
    card.querySelector('#set-touch')?.addEventListener('change', (e) =>
      this.store.updateSettings({
        touchControlsMode: (e.target as HTMLSelectElement).value as 'auto' | 'on' | 'off',
      })
    );
    card.querySelector('#set-gfx')?.addEventListener('change', (e) =>
      this.store.updateSettings({
        graphicsQuality: (e.target as HTMLSelectElement).value as 'low' | 'medium' | 'high',
      })
    );
    card.querySelector('#btn-reset-save')?.addEventListener('click', () => {
      this.store.resetProgress();
      this.render();
    });
  }

  private renderPauseModal() {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';
    card.style.maxWidth = '420px';
    card.innerHTML = `
      <div class="modal-header">
        <h2 style="margin:0;font-size:20px;">Simulare în Pauză</h2>
      </div>
      <button id="btn-pause-resume" class="btn-primary" style="padding:12px;">Continuă Zborul</button>
      <button id="btn-pause-restart" style="padding:11px;">Reîncepe Zborul</button>
      <button id="btn-pause-settings" style="padding:11px;">Setări</button>
      <button id="btn-pause-menu" class="btn-danger" style="padding:11px;">Înapoi la Meniul Principal</button>
    `;
    backdrop.appendChild(card);
    this.root.appendChild(backdrop);

    card.querySelector('#btn-pause-resume')?.addEventListener('click', () => this.actions.onResume());
    card.querySelector('#btn-pause-restart')?.addEventListener('click', () => this.actions.onRestartFlight());
    card.querySelector('#btn-pause-settings')?.addEventListener('click', () => {
      this.modal = 'settings';
      this.render();
    });
    card.querySelector('#btn-pause-menu')?.addEventListener('click', () => this.actions.onReturnToMenu());
  }

  private renderDebriefModal() {
    const d = this.debriefInfo;
    if (!d) return;
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';
    card.style.maxWidth = '500px';

    card.innerHTML = `
      <div class="modal-header">
        <div>
          <div style="font-size:11px;font-weight:700;color:${d.success ? '#4ade80' : '#f87171'};text-transform:uppercase;">
            ${d.success ? 'RAPORT DE ZBOR FINALIZAT' : 'INCIDENT DE ZBOR'}
          </div>
          <h2 style="margin:2px 0 0;font-size:22px;">${d.title}</h2>
        </div>
      </div>
      ${d.reason ? `<p style="margin:0;color:#fca5a5;font-size:14px;">${d.reason}</p>` : ''}
      <div class="settings-grid">
        <div class="setting-row"><span>Durată Zbor</span><strong class="mono">${Math.floor(d.flightTimeSec / 60)}m ${Math.round(d.flightTimeSec % 60)}s</strong></div>
        <div class="setting-row"><span>Viteză Verticală Touchdown</span><strong class="mono">${d.landingFpm !== null ? `${d.landingFpm} fpm` : '—'}</strong></div>
        <div class="setting-row"><span>Calificativ Aterizare</span><strong>${d.landingRating ?? '—'}</strong></div>
        <div class="setting-row"><span>Bonusuri (Lin / Poartă / Meteo)</span><strong class="mono">+${d.bonusPct}%</strong></div>
      </div>
      ${
        d.success
          ? `<div style="padding:14px;border-radius:12px;background:rgba(22,101,52,0.35);border:1px solid #4ade80;display:flex;justify-content:space-between;align-items:center;">
              <span>Total Credite Câștigate</span>
              <strong class="mono" style="font-size:22px;color:#facc15;">+${this.fmtMoney(d.reward)}</strong>
            </div>`
          : ''
      }
      <div style="display:flex;gap:10px;">
        <button id="btn-debrief-retry" class="btn-primary" style="flex:1;padding:12px;">Zboară din Nou</button>
        <button id="btn-debrief-menu" style="flex:1;padding:12px;">Meniu Principal</button>
      </div>
    `;

    backdrop.appendChild(card);
    this.root.appendChild(backdrop);

    card.querySelector('#btn-debrief-retry')?.addEventListener('click', () => this.actions.onRestartFlight());
    card.querySelector('#btn-debrief-menu')?.addEventListener('click', () => this.actions.onReturnToMenu());
  }
}
