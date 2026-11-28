import {
  AIRCRAFT_CATALOG,
  AIRPORTS,
  DEFAULT_SAVE_DATA,
  DEFAULT_SETTINGS,
} from '../constants.ts';
import {
  AircraftSpecs,
  AirportConfig,
  GameSettings,
  SaveData,
} from '../types.ts';

const STORAGE_KEY = 'romata_flight_sim_save_v1';

export class GameStore {
  private data: SaveData;
  private listeners = new Set<() => void>();

  constructor() {
    this.data = this.load();
  }

  private load(): SaveData {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return structuredClone(DEFAULT_SAVE_DATA);
      const parsed = JSON.parse(raw) as Partial<SaveData>;
      return {
        money:
          typeof parsed.money === 'number'
            ? parsed.money
            : DEFAULT_SAVE_DATA.money,
        ownedAircraftIds: Array.isArray(parsed.ownedAircraftIds)
          ? parsed.ownedAircraftIds
          : [...DEFAULT_SAVE_DATA.ownedAircraftIds],
        selectedAircraftId:
          typeof parsed.selectedAircraftId === 'string'
            ? parsed.selectedAircraftId
            : DEFAULT_SAVE_DATA.selectedAircraftId,
        completedMissionsCount:
          typeof parsed.completedMissionsCount === 'number'
            ? parsed.completedMissionsCount
            : 0,
        totalFlightMinutes:
          typeof parsed.totalFlightMinutes === 'number'
            ? parsed.totalFlightMinutes
            : 0,
        bestLandingFpm:
          typeof parsed.bestLandingFpm === 'number'
            ? parsed.bestLandingFpm
            : null,
        settings: {
          ...DEFAULT_SETTINGS,
          ...(parsed.settings || {}),
        },
      };
    } catch {
      return structuredClone(DEFAULT_SAVE_DATA);
    }
  }

  private save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
    } catch {
      // Ignore storage quota errors
    }
    this.notify();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    this.listeners.forEach((fn) => fn());
  }

  getData(): Readonly<SaveData> {
    return this.data;
  }

  getSettings(): Readonly<GameSettings> {
    return this.data.settings;
  }

  updateSettings(partial: Partial<GameSettings>) {
    this.data.settings = {...this.data.settings, ...partial};
    this.save();
  }

  getMoney(): number {
    return this.data.money;
  }

  isOwned(aircraftId: string): boolean {
    return this.data.ownedAircraftIds.includes(aircraftId);
  }

  getSelectedAircraft(): AircraftSpecs {
    return (
      AIRCRAFT_CATALOG.find((a) => a.id === this.data.selectedAircraftId) ??
      AIRCRAFT_CATALOG[0]
    );
  }

  selectAircraft(aircraftId: string): boolean {
    if (!this.isOwned(aircraftId)) return false;
    this.data.selectedAircraftId = aircraftId;
    this.save();
    return true;
  }

  buyAircraft(aircraftId: string): {ok: boolean; reason?: string} {
    const aircraft = AIRCRAFT_CATALOG.find((a) => a.id === aircraftId);
    if (!aircraft) return {ok: false, reason: 'Avion inexistent.'};
    if (this.isOwned(aircraftId)) {
      this.selectAircraft(aircraftId);
      return {ok: true};
    }
    if (this.data.money < aircraft.price) {
      return {ok: false, reason: 'Fonduri insuficiente.'};
    }
    this.data.money -= aircraft.price;
    this.data.ownedAircraftIds.push(aircraftId);
    this.data.selectedAircraftId = aircraftId;
    this.save();
    return {ok: true};
  }

  recordFlightReward(
    amount: number,
    flightTimeSec: number,
    landingFpm: number | null,
    missionCompleted: boolean
  ) {
    this.data.money += Math.max(0, Math.round(amount));
    this.data.totalFlightMinutes += flightTimeSec / 60;
    if (missionCompleted) {
      this.data.completedMissionsCount += 1;
    }
    if (landingFpm !== null) {
      const absFpm = Math.abs(landingFpm);
      if (
        this.data.bestLandingFpm === null ||
        absFpm < Math.abs(this.data.bestLandingFpm)
      ) {
        this.data.bestLandingFpm = Math.round(absFpm);
      }
    }
    this.save();
  }

  getAirport(icao: string): AirportConfig {
    return AIRPORTS.find((a) => a.icao === icao) ?? AIRPORTS[0];
  }

  resetProgress() {
    const settings = {...this.data.settings};
    this.data = structuredClone(DEFAULT_SAVE_DATA);
    this.data.settings = settings;
    this.save();
  }
}
