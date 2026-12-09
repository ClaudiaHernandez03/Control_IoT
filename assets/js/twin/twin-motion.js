/**
 * @file twin-motion.js
 * @description Motor cinemático puro (sin dependencias de DOM/WebGL) para el Gemelo Digital 970 TOP.
 * Implementa:
 *   - Integración continua por delta de tiempo acotado (dt <= 0.05 s)
 *   - Modelo diferencial de orugas: v = (vR + vL) / 2, w = (vR - vL) / W
 *   - Límites angulares seguros (incluyendo rotación de torre ±155° = 310° físicos)
 *   - Caducidad automática por duración autorizada (evita movimientos infinitos sin STOP)
 */

export const JOINT_LIMITS = Object.freeze({
  TURRET_MIN_RAD: -(155 * Math.PI) / 180,
  TURRET_MAX_RAD: (155 * Math.PI) / 180,
  BOOM_MIN_RAD: -0.56,
  BOOM_MAX_RAD: 0.28,
  STICK_MIN_RAD: 0.12,
  STICK_MAX_RAD: 0.76,
  BUCKET_MIN_RAD: -0.24,
  BUCKET_MAX_RAD: 0.68,
  ARENA_BOUND: 2.6,
  TRACK_SEPARATION_UNITS: 0.72,
  DEFAULT_CMD_DURATION_MS: 2200
});

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export class TwinMotionEngine {
  constructor() {
    this.resetPose();
  }

  resetPose() {
    this.state = {
      posX: 0,
      posZ: 0,
      chassisYaw: 0,
      turretYaw: 0,
      boomAngle: -0.18,
      stickAngle: 0.36,
      bucketAngle: 0.30,
      leftTrackPhase: 0,
      rightTrackPhase: 0,
      lightsOn: false,
      speedLevel: 1,
      mode: 'DEMO', // DEMO predeterminado seguro
      activeCode: null,
      remainingMs: 0,
      hornPulse: 0,
      limitReached: null
    };
  }

  /**
   * Aplica un código de comando del catálogo (continuo si `continuous: true`, o con duración acotada).
   * @param {number|null} code
   * @param {{ mode?: 'DEMO'|'REAL'|'STOP', durationMs?: number, continuous?: boolean }} [options]
   */
  applyCommand(code, { mode = 'DEMO', durationMs = JOINT_LIMITS.DEFAULT_CMD_DURATION_MS, continuous = false } = {}) {
    this.state.mode = mode;
    this.state.limitReached = null;

    if (code === null || code === 0 || mode === 'STOP') {
      this.state.activeCode = null;
      this.state.remainingMs = 0;
      return;
    }

    const numericCode = Number(code);
    if (!Number.isFinite(numericCode)) return;

    if (numericCode === 9) {
      this.state.speedLevel =
        this.state.speedLevel === 1 ? 1.6 : this.state.speedLevel > 1 ? 0.65 : 1;
      return;
    }

    if (numericCode === 11) {
      this.state.hornPulse = 1.0;
      return;
    }

    if (numericCode === 10) {
      this.state.lightsOn = !this.state.lightsOn;
      return;
    }

    this.state.activeCode = numericCode;
    this.state.remainingMs = continuous || durationMs === Infinity
      ? Infinity
      : Math.max(200, Math.min(Number(durationMs) || JOINT_LIMITS.DEFAULT_CMD_DURATION_MS, 6000));
  }

  haltImmediate(mode = 'STOP') {
    this.state.mode = mode;
    this.state.activeCode = null;
    this.state.remainingMs = 0;
  }

  /**
   * Integra la cinemática durante `deltaSeconds` (acotado a 0.05 s).
   * @param {number} deltaSeconds
   */
  step(deltaSeconds) {
    const dt = Math.max(0, Math.min(Number(deltaSeconds) || 0, 0.05));
    if (dt === 0) return;

    if (this.state.hornPulse > 0) {
      this.state.hornPulse = Math.max(0, this.state.hornPulse - dt * 1.6);
    }

    const cmd = this.state.activeCode;
    if (this.state.mode === 'STOP' || cmd === null) {
      return;
    }

    if (Number.isFinite(this.state.remainingMs)) {
      this.state.remainingMs -= dt * 1000;
      if (this.state.remainingMs <= 0) {
        this.state.activeCode = null;
        this.state.remainingMs = 0;
        return;
      }
    }

    const sp = this.state.speedLevel;
    const trackWheelSpeed = 1.05 * sp;
    const turretSpeed = 1.15 * sp;
    const armSpeed = 0.68 * sp;

    let vL = 0;
    let vR = 0;

    switch (cmd) {
      case 1: // Avanzar
        vL = trackWheelSpeed;
        vR = trackWheelSpeed;
        break;
      case 2: // Retroceder
        vL = -trackWheelSpeed;
        vR = -trackWheelSpeed;
        break;
      case 3: // Girar izquierda (oruga izq atrás, der adelante)
        vL = -trackWheelSpeed * 0.75;
        vR = trackWheelSpeed * 0.75;
        break;
      case 4: // Girar derecha
        vL = trackWheelSpeed * 0.75;
        vR = -trackWheelSpeed * 0.75;
        break;
      case 5: { // Brazo arriba
        const nextBoom = this.state.boomAngle - armSpeed * dt;
        this.state.boomAngle = clamp(nextBoom, JOINT_LIMITS.BOOM_MIN_RAD, JOINT_LIMITS.BOOM_MAX_RAD);
        this.state.stickAngle = clamp(this.state.stickAngle - armSpeed * 0.55 * dt, JOINT_LIMITS.STICK_MIN_RAD, JOINT_LIMITS.STICK_MAX_RAD);
        this.state.bucketAngle = clamp(this.state.bucketAngle + armSpeed * 0.4 * dt, JOINT_LIMITS.BUCKET_MIN_RAD, JOINT_LIMITS.BUCKET_MAX_RAD);
        if (nextBoom <= JOINT_LIMITS.BOOM_MIN_RAD) {
          this.state.limitReached = 'Límite superior de pluma';
          this.state.activeCode = null;
        }
        break;
      }
      case 6: { // Brazo abajo
        const nextBoom = this.state.boomAngle + armSpeed * dt;
        this.state.boomAngle = clamp(nextBoom, JOINT_LIMITS.BOOM_MIN_RAD, JOINT_LIMITS.BOOM_MAX_RAD);
        this.state.stickAngle = clamp(this.state.stickAngle + armSpeed * 0.55 * dt, JOINT_LIMITS.STICK_MIN_RAD, JOINT_LIMITS.STICK_MAX_RAD);
        this.state.bucketAngle = clamp(this.state.bucketAngle - armSpeed * 0.4 * dt, JOINT_LIMITS.BUCKET_MIN_RAD, JOINT_LIMITS.BUCKET_MAX_RAD);
        if (nextBoom >= JOINT_LIMITS.BOOM_MAX_RAD) {
          this.state.limitReached = 'Límite inferior de pluma';
          this.state.activeCode = null;
        }
        break;
      }
      case 7: { // Girar torre izquierda (+155° máx)
        const nextTurret = this.state.turretYaw + turretSpeed * dt;
        this.state.turretYaw = clamp(nextTurret, JOINT_LIMITS.TURRET_MIN_RAD, JOINT_LIMITS.TURRET_MAX_RAD);
        if (nextTurret >= JOINT_LIMITS.TURRET_MAX_RAD) {
          this.state.limitReached = 'Límite torre +155° (310°)';
          this.state.activeCode = null;
        }
        break;
      }
      case 8: { // Girar torre derecha (-155° máx)
        const nextTurret = this.state.turretYaw - turretSpeed * dt;
        this.state.turretYaw = clamp(nextTurret, JOINT_LIMITS.TURRET_MIN_RAD, JOINT_LIMITS.TURRET_MAX_RAD);
        if (nextTurret <= JOINT_LIMITS.TURRET_MIN_RAD) {
          this.state.limitReached = 'Límite torre -155° (310°)';
          this.state.activeCode = null;
        }
        break;
      }
      default:
        break;
    }

    // Cinemática diferencial de orugas: v = (vR + vL)/2, w = (vR - vL)/W
    if (vL !== 0 || vR !== 0) {
      const linearV = (vR + vL) / 2;
      const angularW = (vR - vL) / JOINT_LIMITS.TRACK_SEPARATION_UNITS;

      this.state.chassisYaw += angularW * dt;
      this.state.posX = clamp(
        this.state.posX + Math.sin(this.state.chassisYaw) * linearV * dt,
        -JOINT_LIMITS.ARENA_BOUND,
        JOINT_LIMITS.ARENA_BOUND
      );
      this.state.posZ = clamp(
        this.state.posZ + Math.cos(this.state.chassisYaw) * linearV * dt,
        -JOINT_LIMITS.ARENA_BOUND,
        JOINT_LIMITS.ARENA_BOUND
      );
      this.state.leftTrackPhase += vL * 0.85 * dt;
      this.state.rightTrackPhase += vR * 0.85 * dt;
    }
  }

  getSnapshot() {
    const radToDeg = (r) => Math.round((r * 180) / Math.PI);
    return {
      mode: this.state.mode,
      activeCode: this.state.activeCode,
      turretDeg: radToDeg(this.state.turretYaw),
      boomDeg: radToDeg(-this.state.boomAngle),
      stickDeg: radToDeg(this.state.stickAngle),
      bucketDeg: radToDeg(this.state.bucketAngle),
      posX: Number(this.state.posX.toFixed(2)),
      posZ: Number(this.state.posZ.toFixed(2)),
      lightsOn: this.state.lightsOn,
      speedLevel: this.state.speedLevel,
      limitReached: this.state.limitReached
    };
  }
}
