export type AircraftCategory = 'mic' | 'pasageri' | 'cargo';

export interface AircraftSpecs {
  id: string;
  name: string;
  romataCode: string;
  category: AircraftCategory;
  categoryLabel: string;
  description: string;
  price: number;
  maxSpeedKts: number;
  cruiseSpeedKts: number;
  stallSpeedKts: number;
  takeoffSpeedKts: number;
  maxThrust: number; // acceleration factor (m/s^2 at full throttle)
  liftFactor: number;
  dragFactor: number;
  rollRate: number; // rad/s
  pitchRate: number; // rad/s
  yawRate: number; // rad/s
  passengers: number;
  cargoKg: number;
  fuelCapacity: number; // liters
  fuelBurnRate: number; // liters/sec at full throttle
  wingSpan: number; // meters (visual & ground clearance)
  gearHeight: number; // center-of-mass height above ground when gear down
  bellyHeight: number; // height if gear up
  cockpitEyeOffset: [number, number, number]; // local [x, y, z] (-Z is forward)
  chaseDistance: number;
  chaseHeight: number;
  engineType: 'prop' | 'turboprop' | 'jet' | 'quadjet';
  primaryColor: number;
  accentColor: number;
}

export interface AirportConfig {
  icao: string;
  name: string;
  city: string;
  region: string;
  description: string;
  x: number;
  z: number;
  elevation: number;
  runwayHeadingDeg: number; // direction aircraft faces on runway (0 = -Z North, 90 = +X East)
  runwayLength: number;
  runwayWidth: number;
  apronOffsetLocal: [number, number]; // local [right, forward] relative to runway center
  gateOffsetLocal: [number, number]; // local [right, forward] for parking gate
  runwayStartOffsetLocal: [number, number]; // local [right, forward] for threshold start
  towerOffsetLocal: [number, number];
  terminalOffsetLocal: [number, number];
  hangarOffsetLocal: [number, number];
  hasMountains?: boolean;
  isCoastal?: boolean;
}

export type MissionType = 'pasageri' | 'cargo' | 'liber';

export interface MissionConfig {
  id: string;
  title: string;
  type: MissionType;
  originIcao: string;
  destinationIcao: string;
  requiredCategory?: AircraftCategory;
  passengerCount: number;
  cargoKg: number;
  reward: number;
  weather: WeatherPreset;
  timeOfDay: TimeOfDayPreset;
  briefing: string;
  distanceKm: number;
}

export type WeatherPreset = 'senin' | 'vant' | 'ploaie' | 'furtuna';
export type TimeOfDayPreset = 'rasarit' | 'zi' | 'apus' | 'noapte' | 'ciclu';
export type CameraMode = 'chase' | 'cockpit' | 'orbit';
export type GameScreen = 'menu' | 'hangar' | 'flying' | 'paused' | 'debrief';

export type FlightPhase =
  | 'COLD_DARK'
  | 'TAXI'
  | 'TAKEOFF'
  | 'CRUISE'
  | 'APPROACH'
  | 'LANDED'
  | 'PARKED'
  | 'CRASHED';

export interface FlightTelemetry {
  airspeedKts: number;
  groundSpeedKts: number;
  altitudeM: number;
  aglM: number; // above ground level
  verticalSpeedFpm: number;
  headingDeg: number;
  pitchDeg: number;
  rollDeg: number;
  throttle: number; // 0..1
  reverseThrust: boolean;
  engineN1: number; // 0..100
  engineRunning: boolean;
  engineStarting: boolean;
  flaps: number; // 0, 0.5, 1
  gearDown: boolean;
  gearTransition: number; // 0 (up) .. 1 (down)
  brakes: boolean;
  lightsOn: boolean;
  stallWarning: boolean;
  onGround: boolean;
  onRunway: boolean;
  onApron: boolean;
  inParkingGate: boolean;
  fuelPercent: number;
  gForce: number;
  windSpeedKts: number;
  windDirDeg: number;
  phase: FlightPhase;
  distToDestKm: number;
  bearingToDestDeg: number;
  lastLandingFpm: number | null;
  lastLandingRating: string | null;
  flightTimeSec: number;
  scoreBonusPercent: number;
}

export interface GameSettings {
  invertedPitch: boolean;
  flightAssist: boolean;
  hudGuides: boolean;
  coldAndDarkStart: boolean;
  audioEnabled: boolean;
  audioVolume: number; // 0..1
  graphicsQuality: 'low' | 'medium' | 'high';
  touchControlsMode: 'auto' | 'on' | 'off';
  cameraSensitivity: number;
}

export interface SaveData {
  money: number;
  ownedAircraftIds: string[];
  selectedAircraftId: string;
  completedMissionsCount: number;
  totalFlightMinutes: number;
  bestLandingFpm: number | null;
  settings: GameSettings;
}

export interface ControlInputs {
  pitch: number; // -1..1 (positive = nose up)
  roll: number; // -1..1 (positive = roll right)
  yaw: number; // -1..1 (positive = yaw right)
  throttleDelta: number; // -1..1 continuous change
  throttleTarget: number | null; // direct slider override 0..1
  brakes: boolean;
  reverseThrust: boolean;
}
