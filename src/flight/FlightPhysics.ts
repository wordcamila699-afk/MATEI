import * as THREE from 'three';
import {AIRPORTS, COASTLINE_X} from '../constants.ts';
import {
  AircraftSpecs,
  AirportConfig,
  ControlInputs,
  FlightPhase,
  FlightTelemetry,
} from '../types.ts';
import {
  airportLocalToWorld,
  getTerrainHeight,
  WeatherState,
  worldToAirportLocal,
} from '../world/WorldBuilder.ts';

const KTS_TO_MS = 0.514444;
const MS_TO_KTS = 1.94384;
const GRAVITY = 9.81;

// Pre-allocated scratch math objects (zero GC in loop)
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _qPitch = new THREE.Quaternion();
const _qRoll = new THREE.Quaternion();
const _qYaw = new THREE.Quaternion();
const _axisX = new THREE.Vector3(1, 0, 0);
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _windVec = new THREE.Vector3();

export interface PhysicsCallbacks {
  onTouchdown?: (fpm: number, onRunway: boolean, rating: string) => void;
  onCrash?: (reason: string) => void;
  onMissionReadyToComplete?: (atGate: boolean) => void;
}

export class FlightPhysics {
  position = new THREE.Vector3();
  velocity = new THREE.Vector3();
  quaternion = new THREE.Quaternion();

  specs: AircraftSpecs;
  originAirport: AirportConfig;
  destAirport: AirportConfig;

  throttle = 0;
  reverseThrust = false;
  engineN1 = 0;
  engineRunning = false;
  engineStarting = false;
  flaps = 0; // 0, 0.5, 1
  gearDown = true;
  gearTransition = 1; // 0..1
  brakes = true;
  lightsOn = true;
  fuelLiters = 100;

  onGround = true;
  wasAirborne = false;
  phase: FlightPhase = 'COLD_DARK';
  lastLandingFpm: number | null = null;
  lastLandingRating: string | null = null;
  flightTimeSec = 0;
  hasTakenOff = false;
  hasCompletedTriggered = false;
  crashReason: string | null = null;

  private angularVelPitch = 0;
  private angularVelRoll = 0;
  private angularVelYaw = 0;
  private gForce = 1;
  private callbacks: PhysicsCallbacks;

  constructor(
    specs: AircraftSpecs,
    origin: AirportConfig,
    dest: AirportConfig,
    coldAndDark: boolean,
    callbacks: PhysicsCallbacks = {}
  ) {
    this.specs = specs;
    this.originAirport = origin;
    this.destAirport = dest;
    this.callbacks = callbacks;
    this.reset(specs, origin, dest, coldAndDark);
  }

  reset(
    specs: AircraftSpecs,
    origin: AirportConfig,
    dest: AirportConfig,
    coldAndDark: boolean
  ) {
    this.specs = specs;
    this.originAirport = origin;
    this.destAirport = dest;
    this.velocity.set(0, 0, 0);
    this.angularVelPitch = 0;
    this.angularVelRoll = 0;
    this.angularVelYaw = 0;
    this.fuelLiters = specs.fuelCapacity;
    this.gearDown = true;
    this.gearTransition = 1;
    this.flaps = coldAndDark ? 0 : 0.5;
    this.lightsOn = true;
    this.onGround = true;
    this.wasAirborne = false;
    this.hasTakenOff = false;
    this.hasCompletedTriggered = false;
    this.lastLandingFpm = null;
    this.lastLandingRating = null;
    this.crashReason = null;
    this.flightTimeSec = 0;
    this.gForce = 1;

    if (coldAndDark) {
      // Spawn at origin Gate facing toward taxiway/runway
      airportLocalToWorld(
        origin,
        origin.gateOffsetLocal[0],
        origin.gateOffsetLocal[1],
        this.position
      );
      this.position.y = origin.elevation + specs.gearHeight;
      const sign = Math.sign(origin.gateOffsetLocal[0]) || 1;
      // Face toward the runway (-sign * 90 deg relative to runway heading)
      const heading = (origin.runwayHeadingDeg - sign * 90 + 360) % 360;
      this.quaternion.setFromAxisAngle(_axisY, -THREE.MathUtils.degToRad(heading));
      this.engineRunning = false;
      this.engineStarting = false;
      this.engineN1 = 0;
      this.throttle = 0;
      this.brakes = true;
      this.phase = 'COLD_DARK';
    } else {
      // Ready on runway threshold facing runway heading
      airportLocalToWorld(
        origin,
        origin.runwayStartOffsetLocal[0],
        origin.runwayStartOffsetLocal[1],
        this.position
      );
      this.position.y = origin.elevation + specs.gearHeight;
      this.quaternion.setFromAxisAngle(
        _axisY,
        -THREE.MathUtils.degToRad(origin.runwayHeadingDeg)
      );
      this.engineRunning = true;
      this.engineStarting = false;
      this.engineN1 = 24;
      this.throttle = 0;
      this.brakes = false;
      this.phase = 'TAKEOFF';
    }
  }

  toggleEngine() {
    if (this.phase === 'CRASHED') return;
    if (this.engineRunning || this.engineStarting) {
      this.engineRunning = false;
      this.engineStarting = false;
      this.throttle = 0;
    } else if (this.fuelLiters > 0.5) {
      this.engineStarting = true;
    }
  }

  toggleGear() {
    if (this.onGround) return;
    this.gearDown = !this.gearDown;
  }

  cycleFlaps() {
    if (this.flaps < 0.25) this.flaps = 0.5;
    else if (this.flaps < 0.75) this.flaps = 1.0;
    else this.flaps = 0;
  }

  toggleLights() {
    this.lightsOn = !this.lightsOn;
  }

  toggleBrakes() {
    this.brakes = !this.brakes;
  }

  step(
    dt: number,
    inputs: ControlInputs,
    weather: WeatherState,
    flightAssist: boolean
  ): FlightTelemetry {
    if (this.phase === 'CRASHED') {
      return this.buildTelemetry(weather);
    }

    this.flightTimeSec += dt;

    // 1. Engine Spooling & Fuel
    if (this.engineStarting) {
      this.engineN1 = Math.min(24, this.engineN1 + dt * 14);
      if (this.engineN1 >= 23) {
        this.engineStarting = false;
        this.engineRunning = true;
        if (this.phase === 'COLD_DARK') this.phase = 'TAXI';
      }
    } else if (this.engineRunning) {
      if (inputs.throttleTarget !== null) {
        this.throttle = THREE.MathUtils.clamp(inputs.throttleTarget, 0, 1);
      } else {
        this.throttle = THREE.MathUtils.clamp(
          this.throttle + inputs.throttleDelta * dt * 0.55,
          0,
          1
        );
      }
      this.reverseThrust = this.onGround && inputs.reverseThrust;
      const targetN1 = 22 + this.throttle * 78;
      this.engineN1 = THREE.MathUtils.damp(this.engineN1, targetN1, 3.2, dt);

      this.fuelLiters = Math.max(
        0,
        this.fuelLiters - this.specs.fuelBurnRate * (0.12 + this.throttle * 0.88) * dt
      );
      if (this.fuelLiters <= 0.01) {
        this.engineRunning = false;
        this.throttle = 0;
      }
    } else {
      this.throttle = 0;
      this.reverseThrust = false;
      this.engineN1 = THREE.MathUtils.damp(this.engineN1, 0, 1.8, dt);
    }

    // 2. Landing gear smooth animation
    const gearTarget = this.gearDown ? 1 : 0;
    this.gearTransition = THREE.MathUtils.lerp(
      this.gearTransition,
      gearTarget,
      Math.min(1, dt * 4.5)
    );

    // Brakes
    if (inputs.brakes) {
      this.brakes = true;
    }

    // 3. Basis vectors from quaternion
    _forward.set(0, 0, -1).applyQuaternion(this.quaternion).normalize();
    _right.set(1, 0, 0).applyQuaternion(this.quaternion).normalize();
    _up.set(0, 1, 0).applyQuaternion(this.quaternion).normalize();

    // Wind vector
    const windMs = weather.windSpeedKts * KTS_TO_MS;
    const windRad = THREE.MathUtils.degToRad(weather.windDirDeg);
    _windVec.set(Math.sin(windRad) * windMs, 0, -Math.cos(windRad) * windMs);

    // Airspeed relative to air mass
    const airVelX = this.velocity.x - (this.onGround ? 0 : _windVec.x);
    const airVelY = this.velocity.y;
    const airVelZ = this.velocity.z - (this.onGround ? 0 : _windVec.z);
    const forwardAirspeed = Math.max(
      0,
      airVelX * _forward.x + airVelY * _forward.y + airVelZ * _forward.z
    );
    const totalAirspeed = Math.hypot(airVelX, airVelY, airVelZ);
    const airspeedKts = forwardAirspeed * MS_TO_KTS;

    // 4. Control moments & stability
    const controlAuthority = THREE.MathUtils.clamp(
      (airspeedKts / this.specs.takeoffSpeedKts) * 1.15,
      this.onGround ? 0.25 : 0.35,
      1.25
    );

    _euler.setFromQuaternion(this.quaternion, 'YXZ');
    const currentRollRad = _euler.z;
    const currentPitchRad = _euler.x;

    if (this.onGround) {
      // Ground steering: both roll (A/D) and yaw (Q/Z) steer nosewheel smoothly
      const steerInput = THREE.MathUtils.clamp(inputs.roll + inputs.yaw, -1, 1);
      const speedFactor = THREE.MathUtils.clamp(this.velocity.length() / 8, 0, 1.4);
      const groundYawRate = -steerInput * 0.85 * speedFactor;

      _qYaw.setFromAxisAngle(_axisY, groundYawRate * dt);
      this.quaternion.premultiply(_qYaw);

      // Allow nose rotation pitch-up once above 65% takeoff speed
      const rotateAuthority = THREE.MathUtils.clamp(
        (airspeedKts - this.specs.takeoffSpeedKts * 0.65) /
          (this.specs.takeoffSpeedKts * 0.35),
        0,
        1
      );
      const targetPitchRate = inputs.pitch * this.specs.pitchRate * 0.72 * rotateAuthority;
      this.angularVelPitch = THREE.MathUtils.damp(this.angularVelPitch, targetPitchRate, 8, dt);

      if (this.angularVelPitch > 0.01 || currentPitchRad > 0.002) {
        const nextPitch = THREE.MathUtils.clamp(
          currentPitchRad + this.angularVelPitch * dt,
          0,
          0.26
        );
        _euler.setFromQuaternion(this.quaternion, 'YXZ');
        _euler.x = nextPitch;
        _euler.z = THREE.MathUtils.damp(_euler.z, 0, 10, dt);
        this.quaternion.setFromEuler(_euler);
      } else {
        // Keep level on ground
        _euler.setFromQuaternion(this.quaternion, 'YXZ');
        _euler.x = THREE.MathUtils.damp(_euler.x, 0, 10, dt);
        _euler.z = THREE.MathUtils.damp(_euler.z, 0, 10, dt);
        this.quaternion.setFromEuler(_euler);
      }
    } else {
      // Airborne 6-DoF rotation
      let rollCmd = inputs.roll;
      let pitchCmd = inputs.pitch;

      // Flight assist gentle auto-leveling when controls are neutral
      if (flightAssist) {
        if (Math.abs(rollCmd) < 0.05) {
          rollCmd = THREE.MathUtils.clamp(currentRollRad * 1.4, -0.65, 0.65);
        }
        if (Math.abs(pitchCmd) < 0.05 && Math.abs(currentPitchRad) > 0.04) {
          pitchCmd = THREE.MathUtils.clamp(-currentPitchRad * 0.6, -0.35, 0.35);
        }
      }

      // Turbulence buffeting in windy/stormy skies
      const turbPitch =
        weather.turbulence * Math.sin(this.flightTimeSec * 4.7) * 0.12;
      const turbRoll =
        weather.turbulence * Math.cos(this.flightTimeSec * 3.9) * 0.22;

      this.angularVelPitch = THREE.MathUtils.damp(
        this.angularVelPitch,
        pitchCmd * this.specs.pitchRate * controlAuthority + turbPitch,
        6.5,
        dt
      );
      this.angularVelRoll = THREE.MathUtils.damp(
        this.angularVelRoll,
        -rollCmd * this.specs.rollRate * controlAuthority + turbRoll,
        7.5,
        dt
      );

      // Coordinated bank-to-turn yaw + explicit rudder
      const bankTurnYaw = Math.sin(currentRollRad) * 0.42;
      this.angularVelYaw = THREE.MathUtils.damp(
        this.angularVelYaw,
        -inputs.yaw * this.specs.yawRate + bankTurnYaw,
        5.0,
        dt
      );

      _qPitch.setFromAxisAngle(_axisX, this.angularVelPitch * dt);
      _qRoll.setFromAxisAngle(_axisZ, this.angularVelRoll * dt);
      _qYaw.setFromAxisAngle(_axisY, this.angularVelYaw * dt);

      // Apply local pitch & roll, plus world-Y coordinated turn
      this.quaternion.multiply(_qPitch);
      this.quaternion.multiply(_qRoll);
      this.quaternion.premultiply(_qYaw);
      this.quaternion.normalize();
    }

    // Recompute basis after rotation
    _forward.set(0, 0, -1).applyQuaternion(this.quaternion).normalize();
    _up.set(0, 1, 0).applyQuaternion(this.quaternion).normalize();

    // 5. Aerodynamic Forces & Thrust
    const thrustNorm = Math.max(0, (this.engineN1 - 15) / 85);
    let thrustAccel = this.engineRunning ? thrustNorm * this.specs.maxThrust : 0;
    if (this.reverseThrust) {
      thrustAccel = -this.specs.maxThrust * 0.42;
    }

    // Altitude air density factor
    const airDensity = Math.max(0.45, 1 - this.position.y / 14000);

    // Angle of attack approximation
    let aoa = 0;
    if (totalAirspeed > 4) {
      const velDirY = airVelY / totalAirspeed;
      aoa = THREE.MathUtils.clamp(_forward.y - velDirY, -0.35, 0.45);
    }

    // Stall check
    const effectiveStallKts = this.specs.stallSpeedKts * (1 - this.flaps * 0.18);
    const isStalling =
      !this.onGround &&
      this.position.y - getTerrainHeight(this.position.x, this.position.z) > 8 &&
      airspeedKts < effectiveStallKts;

    // Lift calculation (balanced so cruise at ~65% throttle maintains level flight cleanly)
    const takeoffSpeedMs = this.specs.takeoffSpeedKts * KTS_TO_MS;
    const speedRatio = forwardAirspeed / Math.max(10, takeoffSpeedMs);
    const flapLift = 1 + this.flaps * 0.42;
    const aoaLift = 1 + THREE.MathUtils.clamp(aoa * 2.8, -0.5, 0.9);

    // Ground effect within 10m
    const terrainY = getTerrainHeight(this.position.x, this.position.z);
    const agl = Math.max(0, this.position.y - terrainY);
    const groundEffect = agl < 10 ? 1 + (1 - agl / 10) * 0.18 : 1;

    let liftAccel =
      GRAVITY *
      Math.pow(speedRatio, 1.85) *
      this.specs.liftFactor *
      flapLift *
      aoaLift *
      airDensity *
      groundEffect;

    if (isStalling) {
      liftAccel *= 0.45;
      // Gentle nose-down stall recovery moment
      _qPitch.setFromAxisAngle(_axisX, -0.25 * dt);
      this.quaternion.multiply(_qPitch);
    }
    liftAccel = Math.min(liftAccel, GRAVITY * 2.8);

    // Drag calculation
    const gearDrag = this.gearDown ? 0.012 : 0;
    const flapDrag = this.flaps * 0.018;
    const totalDragCoeff =
      (this.specs.dragFactor + gearDrag + flapDrag) * (1 + Math.abs(aoa) * 1.4);
    const dragAccel = totalDragCoeff * forwardAirspeed * 0.36;

    // Apply accelerations
    this.velocity.addScaledVector(_forward, thrustAccel * dt);
    this.velocity.addScaledVector(_up, liftAccel * dt);
    this.velocity.y -= GRAVITY * dt;

    // Align velocity gently toward nose direction (weathervane aerodynamic stability)
    if (!this.onGround && totalAirspeed > 8) {
      const targetSpeed = Math.max(0, forwardAirspeed - dragAccel * dt);
      const alignRate = THREE.MathUtils.clamp(1.8 + controlAuthority * 1.6, 1.5, 4.5);
      const desiredVelX = _forward.x * targetSpeed + _windVec.x;
      const desiredVelZ = _forward.z * targetSpeed + _windVec.z;
      this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, desiredVelX, Math.min(1, alignRate * dt));
      this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, desiredVelZ, Math.min(1, alignRate * dt));
      // Vertical velocity damping when flying smoothly
      const desiredVelY = _forward.y * targetSpeed;
      const climbAssist = Math.abs(liftAccel - GRAVITY) < 4.5 ? 0.9 : 0.35;
      this.velocity.y = THREE.MathUtils.lerp(
        this.velocity.y,
        desiredVelY + (liftAccel - GRAVITY) * 0.35,
        Math.min(1, climbAssist * dt)
      );
    } else if (this.onGround) {
      // Ground rolling alignment & friction / braking
      const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
      const sign = this.velocity.dot(_forward) >= -0.2 ? 1 : -1;
      const frictionDecel = this.brakes ? 14.5 : 1.15;
      const nextHoriz = Math.max(0, horizSpeed - frictionDecel * dt);
      this.velocity.x = _forward.x * nextHoriz * sign;
      this.velocity.z = _forward.z * nextHoriz * sign;

      // Lift off when upward acceleration exceeds gravity
      if (liftAccel > GRAVITY * 1.04 && _forward.y > 0.02) {
        this.onGround = false;
        this.wasAirborne = true;
        this.hasTakenOff = true;
        this.brakes = false;
        this.velocity.y = Math.max(this.velocity.y, 1.6);
      }
    }

    // Clamp max airspeed cleanly
    const maxMs = this.specs.maxSpeedKts * KTS_TO_MS;
    if (this.velocity.length() > maxMs) {
      this.velocity.setLength(maxMs);
    }

    // 6. Integrate position
    this.position.addScaledVector(this.velocity, dt);

    // Keep inside world bounds softly
    const bound = 11400;
    if (Math.abs(this.position.x) > bound || Math.abs(this.position.z) > bound) {
      this.position.x = THREE.MathUtils.clamp(this.position.x, -bound, bound);
      this.position.z = THREE.MathUtils.clamp(this.position.z, -bound, bound);
      // Turn gently back toward center
      _qYaw.setFromAxisAngle(_axisY, 0.8 * dt);
      this.quaternion.premultiply(_qYaw);
    }

    // 7. Ground / Terrain / Sea collision check
    const newGroundY = getTerrainHeight(this.position.x, this.position.z);
    const effectiveSeaY = this.position.x > COASTLINE_X ? Math.max(0, newGroundY) : newGroundY;
    const contactOffset = this.gearDown ? this.specs.gearHeight : this.specs.bellyHeight;
    const minY = effectiveSeaY + contactOffset;

    if (this.position.y <= minY) {
      const impactFpm = -this.velocity.y * 196.85;
      const surf = this.getSurfaceInfo();

      if (!this.onGround && this.wasAirborne) {
        // Touchdown event!
        const overWater = this.position.x > COASTLINE_X && newGroundY <= 0.5;
        const rollAbs = Math.abs(THREE.MathUtils.radToDeg(currentRollRad));
        if (overWater) {
          this.triggerCrash('Amerizare neautorizată în Marea Neagră!');
        } else if (!this.gearDown) {
          this.triggerCrash('Aterizare fără trenul de aterizare coborât (Gear Up)!');
        } else if (impactFpm > 1450) {
          this.triggerCrash(`Impact prea violent la aterizare (${Math.round(impactFpm)} fpm)!`);
        } else if (rollAbs > 36) {
          this.triggerCrash('Aripă lovită de sol la aterizare (înclinare prea mare)!');
        } else {
          this.lastLandingFpm = Math.round(impactFpm);
          this.lastLandingRating =
            impactFpm <= 180
              ? 'Aterizare Perfectă!'
              : impactFpm <= 380
                ? 'Aterizare Lină'
                : impactFpm <= 750
                  ? 'Aterizare Fermă'
                  : 'Aterizare Dură';
          this.callbacks.onTouchdown?.(
            this.lastLandingFpm,
            surf.onRunway,
            this.lastLandingRating
          );
        }
      }

      if ((this.phase as FlightPhase) !== 'CRASHED') {
        this.position.y = minY;
        this.velocity.y = Math.max(0, this.velocity.y);
        this.onGround = true;
      }
    } else if (this.position.y > minY + 1.8) {
      this.onGround = false;
      this.wasAirborne = true;
      this.hasTakenOff = true;
    }

    this.gForce = THREE.MathUtils.damp(this.gForce, Math.max(0.2, liftAccel / GRAVITY), 6, dt);

    // 8. Update Mission Phase
    this.updatePhase(airspeedKts);

    return this.buildTelemetry(weather);
  }

  private triggerCrash(reason: string) {
    this.phase = 'CRASHED';
    this.crashReason = reason;
    this.velocity.set(0, 0, 0);
    this.engineRunning = false;
    this.engineStarting = false;
    this.callbacks.onCrash?.(reason);
  }

  private getSurfaceInfo(): {
    onRunway: boolean;
    onApron: boolean;
    inParkingGate: boolean;
    nearestAirport: AirportConfig | null;
  } {
    for (const ap of AIRPORTS) {
      const local = worldToAirportLocal(ap, this.position.x, this.position.z);
      const onRunway =
        Math.abs(local.right) <= ap.runwayWidth * 0.62 &&
        Math.abs(local.forward) <= ap.runwayLength * 0.52;
      const onApron =
        Math.abs(local.right - ap.apronOffsetLocal[0]) <= 80 &&
        Math.abs(local.forward - ap.apronOffsetLocal[1]) <= 120;
      const gateDist = Math.hypot(
        local.right - ap.gateOffsetLocal[0],
        local.forward - ap.gateOffsetLocal[1]
      );
      const inParkingGate = gateDist <= 22;
      if (onRunway || onApron || inParkingGate) {
        return {onRunway, onApron, inParkingGate, nearestAirport: ap};
      }
    }
    return {onRunway: false, onApron: false, inParkingGate: false, nearestAirport: null};
  }

  private updatePhase(airspeedKts: number) {
    if ((this.phase as FlightPhase) === 'CRASHED') return;

    const surf = this.getSurfaceInfo();
    const distDestKm =
      Math.hypot(this.position.x - this.destAirport.x, this.position.z - this.destAirport.z) /
      1000;

    if (!this.engineRunning && !this.hasTakenOff && this.onGround) {
      this.phase = 'COLD_DARK';
      return;
    }

    if (this.onGround && !this.hasTakenOff) {
      if (surf.onRunway && (this.throttle > 0.45 || airspeedKts > 25)) {
        this.phase = 'TAKEOFF';
      } else {
        this.phase = 'TAXI';
      }
      return;
    }

    if (!this.onGround) {
      if (distDestKm < 2.3) {
        this.phase = 'APPROACH';
      } else {
        this.phase = 'CRUISE';
      }
      return;
    }

    // On ground AFTER having taken off
    if (this.onGround && this.hasTakenOff) {
      const speedKts = this.velocity.length() * MS_TO_KTS;
      if (
        distDestKm < 1.8 &&
        surf.inParkingGate &&
        speedKts < 4 &&
        !this.engineRunning
      ) {
        this.phase = 'PARKED';
        if (!this.hasCompletedTriggered) {
          this.hasCompletedTriggered = true;
          this.callbacks.onMissionReadyToComplete?.(true);
        }
      } else {
        this.phase = 'LANDED';
        if (
          distDestKm < 1.8 &&
          (surf.onRunway || surf.onApron || surf.inParkingGate) &&
          speedKts < 3.5 &&
          !this.hasCompletedTriggered &&
          surf.inParkingGate &&
          !this.engineRunning
        ) {
          this.hasCompletedTriggered = true;
          this.callbacks.onMissionReadyToComplete?.(true);
        }
      }
    }
  }

  buildTelemetry(weather: WeatherState): FlightTelemetry {
    _forward.set(0, 0, -1).applyQuaternion(this.quaternion).normalize();
    _euler.setFromQuaternion(this.quaternion, 'YXZ');

    const headingRad = Math.atan2(_forward.x, -_forward.z);
    const headingDeg = (THREE.MathUtils.radToDeg(headingRad) + 360) % 360;
    const pitchDeg = THREE.MathUtils.radToDeg(_euler.x);
    const rollDeg = THREE.MathUtils.radToDeg(-_euler.z);

    const terrainY = getTerrainHeight(this.position.x, this.position.z);
    const aglM = Math.max(0, this.position.y - terrainY - (this.gearDown ? this.specs.gearHeight : this.specs.bellyHeight));

    const dx = this.destAirport.x - this.position.x;
    const dz = this.destAirport.z - this.position.z;
    const distToDestKm = Math.hypot(dx, dz) / 1000;
    const bearingToDestDeg = (THREE.MathUtils.radToDeg(Math.atan2(dx, -dz)) + 360) % 360;

    const surf = this.getSurfaceInfo();
    const groundSpeedKts = Math.hypot(this.velocity.x, this.velocity.z) * MS_TO_KTS;
    const airspeedKts = this.velocity.length() * MS_TO_KTS;
    const effectiveStallKts = this.specs.stallSpeedKts * (1 - this.flaps * 0.18);
    const stallWarning = !this.onGround && aglM > 8 && airspeedKts < effectiveStallKts;

    let bonus = 0;
    if (this.lastLandingFpm !== null && Math.abs(this.lastLandingFpm) <= 250) bonus += 30;
    if (surf.inParkingGate) bonus += 25;
    if (weather.preset === 'furtuna' || weather.preset === 'ploaie') bonus += 25;

    return {
      airspeedKts,
      groundSpeedKts,
      altitudeM: Math.max(0, this.position.y),
      aglM,
      verticalSpeedFpm: this.velocity.y * 196.85,
      headingDeg,
      pitchDeg,
      rollDeg,
      throttle: this.throttle,
      reverseThrust: this.reverseThrust,
      engineN1: this.engineN1,
      engineRunning: this.engineRunning,
      engineStarting: this.engineStarting,
      flaps: this.flaps,
      gearDown: this.gearDown,
      gearTransition: this.gearTransition,
      brakes: this.brakes,
      lightsOn: this.lightsOn,
      stallWarning,
      onGround: this.onGround,
      onRunway: surf.onRunway,
      onApron: surf.onApron,
      inParkingGate: surf.inParkingGate,
      fuelPercent: (this.fuelLiters / this.specs.fuelCapacity) * 100,
      gForce: this.gForce,
      windSpeedKts: weather.windSpeedKts,
      windDirDeg: weather.windDirDeg,
      phase: this.phase,
      distToDestKm,
      bearingToDestDeg,
      lastLandingFpm: this.lastLandingFpm,
      lastLandingRating: this.lastLandingRating,
      flightTimeSec: this.flightTimeSec,
      scoreBonusPercent: bonus,
    };
  }
}
