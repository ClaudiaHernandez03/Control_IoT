/**
 * @file input.arbitrator.js
 * @description Árbitro centralizado de las 4 modalidades de entrada (Req. 2.2, 8.1, 9.3):
 *   1. JOYSTICK (Dual-Joystick táctil/mouse) — activo por defecto
 *   2. GYRO (Giroscopio / DeviceOrientationEvent con zona muerta)
 *   3. VOICE (Voz mediante SpeechRecognition con confirmación explícita obligatoria)
 *   4. GESTURES (Gestos con umbral de confianza estricto; no activa movimientos ambiguos)
 *
 * Regla de seguridad:
 *   - Solo UNA modalidad activa a la vez.
 *   - Al cambiar de modalidad se ejecuta STOP inmediatamente.
 */

export const INPUT_SOURCES = Object.freeze({
  JOYSTICK: 'JOYSTICK',
  GYRO: 'GYRO',
  VOICE: 'VOICE',
  GESTURES: 'GESTURES'
});

const VOICE_COMMAND_MAP = [
  { pattern: /\b(avanzar|adelante)\b/i, code: 1, label: 'Avanzar' },
  { pattern: /\b(retroceder|atras|atrás|reversa)\b/i, code: 2, label: 'Retroceder' },
  { pattern: /\b(izquierda|doblar izquierda)\b/i, code: 3, label: 'Girar izquierda' },
  { pattern: /\b(derecha|doblar derecha)\b/i, code: 4, label: 'Girar derecha' },
  { pattern: /\b(subir brazo|brazo arriba|arriba)\b/i, code: 5, label: 'Brazo arriba' },
  { pattern: /\b(bajar brazo|brazo abajo|abajo)\b/i, code: 6, label: 'Brazo abajo' },
  { pattern: /\b(torre izquierda)\b/i, code: 7, label: 'Torre izquierda' },
  { pattern: /\b(torre derecha)\b/i, code: 8, label: 'Torre derecha' },
  { pattern: /\b(velocidad)\b/i, code: 9, label: 'Velocidad' },
  { pattern: /\b(luz|luces)\b/i, code: 10, label: 'Luz' },
  { pattern: /\b(sonido|claxon|bocina)\b/i, code: 11, label: 'Sonido' },
  { pattern: /\b(demo)\b/i, code: 12, label: 'Demo' },
  { pattern: /\b(detener|alto|para|stop)\b/i, code: 0, label: 'DETENER' }
];

export class InputArbitrator {
  /**
   * @param {object} options
   * @param {(code: number, source: string, label: string) => void} options.onCommand
   * @param {(reason: string) => void} options.onStop
   * @param {(status: object) => void} [options.onStatusChange]
   */
  constructor({
    onCommand,
    onStop,
    onStatusChange = null,
    onSourceSwitch = null,
    onGyroTelemetry = null,
    useUnifiedVoice = true
  }) {
    this.onCommand = onCommand;
    this.onStop = onStop;
    this.onStatusChange = onStatusChange;
    this.onSourceSwitch = onSourceSwitch;
    this.onGyroTelemetry = onGyroTelemetry;
    this.useUnifiedVoice = Boolean(useUnifiedVoice);

    this.activeSource = INPUT_SOURCES.JOYSTICK;
    this.pendingVoiceCommand = null;

    this.gyroHandler = null;
    this.motionHandler = null;
    this.lastGyroCode = null;
    this.sensorHoldActive = false;
    this.gyroBaseline = { beta: 0, gamma: 0, alpha: 0, calibrated: false };
    this.rawOrientation = { beta: 0, gamma: 0 };
    this.gravityBase = null;
    this.hasRealLinearAccel = false;
    this.lastShakeAt = 0;
    this.speechRecognition = null;
  }

  getActiveSource() {
    return this.activeSource;
  }

  /**
   * Cambia la modalidad activa ejecutando STOP primero (Req. 8.1).
   * @param {'JOYSTICK'|'GYRO'|'VOICE'|'GESTURES'} nextSource
   */
  async switchSource(nextSource) {
    if (!Object.values(INPUT_SOURCES).includes(nextSource)) return;
    if (nextSource === this.activeSource) return;

    this.#teardownCurrentSource();
    this.onStop?.(`CAMBIO_MODALIDAD_${this.activeSource}_A_${nextSource}`);
    this.activeSource = nextSource;
    this.pendingVoiceCommand = null;

    this.onSourceSwitch?.(nextSource, this.activeSource);

    if (nextSource === INPUT_SOURCES.GYRO) {
      await this.#enableGyro();
    } else if (nextSource === INPUT_SOURCES.VOICE) {
      if (this.useUnifiedVoice) {
        this.#emitStatus('Voz tipo Alexa lista · Toca el micrófono y di "Excavadora"');
        return;
      }
      this.#enableVoice();
    }

    this.#emitStatus(`Modalidad activa: ${nextSource}`);
  }

  setSensorHoldActive(active) {
    const next = Boolean(active);
    if (this.sensorHoldActive === next) return;
    this.sensorHoldActive = next;
    this.lastGyroCode = null;
    if (!next) {
      this.onStop?.('SENSOR_HOLD_RELEASED');
      this.onGyroTelemetry?.({
        beta: 0,
        gamma: 0,
        alpha: 0,
        code: null,
        label: 'En espera (mantén presionado para controlar)',
        holdActive: false
      });
    } else {
      this.gyroBaseline.calibrated = false;
    }
  }

  async calibrateGyro() {
    this.gyroBaseline.calibrated = false;
    this.lastGyroCode = null;
    if (!this.gyroHandler && this.activeSource === INPUT_SOURCES.GYRO) {
      await this.#enableGyro();
    }
    this.#emitStatus('Sensores calibrados en posición neutral');
  }

  #teardownCurrentSource() {
    this.sensorHoldActive = false;
    if (this.gyroHandler) {
      window.removeEventListener('deviceorientation', this.gyroHandler);
      this.gyroHandler = null;
      this.lastGyroCode = null;
    }
    if (this.motionHandler) {
      window.removeEventListener('devicemotion', this.motionHandler);
      this.motionHandler = null;
    }
    if (this.speechRecognition) {
      try {
        this.speechRecognition.stop();
      } catch {
        // Ignorar
      }
      this.speechRecognition = null;
    }
  }

  async #enableGyro() {
    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      this.#emitStatus('Giroscopio no disponible en este dispositivo', 'warn');
      return;
    }

    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        const perm = await DeviceOrientationEvent.requestPermission();
        if (perm !== 'granted') {
          this.#emitStatus('Permiso de giroscopio denegado', 'warn');
          return;
        }
      } catch {
        this.#emitStatus('No se pudo solicitar permiso de giroscopio', 'warn');
        return;
      }
    }

    this.gyroBaseline.calibrated = false;

    this.gyroHandler = (evt) => {
      if (this.activeSource !== INPUT_SOURCES.GYRO) return;
      const rawBeta = Number(evt.beta ?? 0);
      const rawGamma = Number(evt.gamma ?? 0);
      const rawAlpha = Number(evt.alpha ?? 0);
      this.rawOrientation = { beta: rawBeta, gamma: rawGamma };
      if (!this.gyroBaseline.calibrated) {
        this.gyroBaseline = { beta: rawBeta, gamma: rawGamma, alpha: rawAlpha, calibrated: true };
      }

      const beta = rawBeta - this.gyroBaseline.beta;
      const gamma = rawGamma - this.gyroBaseline.gamma;
      const alpha = ((rawAlpha - this.gyroBaseline.alpha + 540) % 360) - 180;

      let code = null;
      let label = 'NEUTRAL';

      if (beta < -18) {
        code = 1;
        label = 'Avanzar (#1)';
      } else if (beta > 20) {
        code = 2;
        label = 'Retroceder (#2)';
      } else if (gamma < -20) {
        code = 3;
        label = 'Girar izquierda (#3)';
      } else if (gamma > 20) {
        code = 4;
        label = 'Girar derecha (#4)';
      } else if (alpha > 28) {
        code = 7;
        label = 'Girar torre izquierda (#7)';
      } else if (alpha < -28) {
        code = 8;
        label = 'Girar torre derecha (#8)';
      }

      this.onGyroTelemetry?.({
        beta,
        gamma,
        alpha,
        code,
        label: this.sensorHoldActive ? label : 'En espera (mantén presionado)',
        holdActive: this.sensorHoldActive
      });

      if (!this.sensorHoldActive) return;
      if (Date.now() - this.lastShakeAt < 900) return;

      if (code === this.lastGyroCode) return;
      this.lastGyroCode = code;

      if (code === null) {
        this.onStop?.('GYRO_NEUTRAL');
      } else {
        this.onCommand?.(code, INPUT_SOURCES.GYRO, `${label} (Sensores)`);
      }
    };

    // Sacudida vertical del brazo (misma lógica de practica-5-2-sensores-iot: umbral 1.8 m/s², SHAKE_SIGN = -1)
    this.motionHandler = (evt) => {
      if (this.activeSource !== INPUT_SOURCES.GYRO || !this.sensorHoldActive) return;

      const rad = Math.PI / 180;
      const b = (this.rawOrientation?.beta || 0) * rad;
      const g = (this.rawOrientation?.gamma || 0) * rad;
      const ux = -Math.cos(b) * Math.sin(g);
      const uy = Math.sin(b);
      const uz = Math.cos(b) * Math.cos(g);

      const lin = evt.acceleration;
      const inc = evt.accelerationIncludingGravity;
      const linFinite = lin && Number.isFinite(lin.x) && Number.isFinite(lin.y) && Number.isFinite(lin.z);
      const incFinite = inc && Number.isFinite(inc.x) && Number.isFinite(inc.y) && Number.isFinite(inc.z);

      if (linFinite && (Math.abs(lin.x) > 0.05 || Math.abs(lin.y) > 0.05 || Math.abs(lin.z) > 0.05)) {
        this.hasRealLinearAccel = true;
      }

      let worldVertical = 0;
      if (linFinite && (this.hasRealLinearAccel || !incFinite)) {
        worldVertical = lin.x * ux + lin.y * uy + lin.z * uz;
      } else if (incFinite) {
        const dot = inc.x * ux + inc.y * uy + inc.z * uz;
        if (this.gravityBase === null) {
          this.gravityBase = dot;
        } else if (Math.abs(dot - this.gravityBase) < 2.5) {
          this.gravityBase = 0.95 * this.gravityBase + 0.05 * dot;
        }
        const s = this.gravityBase >= 0 ? 1 : -1;
        const gMag = Math.abs(this.gravityBase) || 9.81;
        worldVertical = s * dot - gMag;
      } else {
        return;
      }

      const now = Date.now();
      if (Math.abs(worldVertical) < 1.8 || now - this.lastShakeAt < 1100) return;

      const signed = worldVertical * -1; // SHAKE_SIGN = -1
      this.lastShakeAt = now;
      this.lastGyroCode = null;
      if (signed > 0) {
        this.onCommand?.(5, INPUT_SOURCES.GYRO, 'Mover brazo arriba (Sensor)');
        this.onGyroTelemetry?.({ beta: this.rawOrientation.beta, gamma: this.rawOrientation.gamma, alpha: 0, code: 5, label: 'Mover brazo arriba (#5)', holdActive: true });
      } else {
        this.onCommand?.(6, INPUT_SOURCES.GYRO, 'Mover brazo abajo (Sensor)');
        this.onGyroTelemetry?.({ beta: this.rawOrientation.beta, gamma: this.rawOrientation.gamma, alpha: 0, code: 6, label: 'Mover brazo abajo (#6)', holdActive: true });
      }
    };

    window.addEventListener('deviceorientation', this.gyroHandler);
    window.addEventListener('devicemotion', this.motionHandler);
    this.#emitStatus('Sensores en línea · Inclina el teléfono (zona muerta ±18°)');
  }

  #enableVoice() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      this.#emitStatus('Reconocimiento de voz no soportado en este navegador', 'warn');
      return;
    }

    const rec = new SpeechRec();
    rec.lang = 'es-MX';
    rec.continuous = true;
    rec.interimResults = false;

    rec.onresult = (event) => {
      if (this.activeSource !== INPUT_SOURCES.VOICE) return;
      const transcript = event.results[event.results.length - 1][0].transcript.trim();
      this.processVoiceTranscript(transcript);
    };

    rec.onerror = () => {
      this.#emitStatus('Error en micrófono de voz · Revisa permisos', 'warn');
    };

    try {
      rec.start();
      this.speechRecognition = rec;
      this.#emitStatus('Voz activa · Di un comando (requiere confirmación)');
    } catch {
      this.#emitStatus('No se pudo iniciar reconocimiento de voz', 'warn');
    }
  }

  /**
   * Procesa texto de voz exigiendo confirmación explícita (excepto DETENER, que es prioritario).
   * @param {string} transcript
   */
  processVoiceTranscript(transcript) {
    const text = String(transcript || '').trim();
    if (!text) return;

    // DETENER siempre tiene prioridad inmediata sin esperar confirmación
    if (/\b(detener|alto|para|stop)\b/i.test(text)) {
      this.pendingVoiceCommand = null;
      this.onStop?.('VOICE_STOP');
      this.#emitStatus(`Voz: PARO inmediato ("${text}")`, 'danger');
      return;
    }

    // Si hay comando pendiente y el usuario confirma
    if (this.pendingVoiceCommand && /\b(confirmar|confirmo|si|sí|ejecutar|adelante)\b/i.test(text)) {
      const cmd = this.pendingVoiceCommand;
      this.pendingVoiceCommand = null;
      this.onCommand?.(cmd.code, INPUT_SOURCES.VOICE, `${cmd.label} (Voz confirmada)`);
      this.#emitStatus(`Voz confirmada y ejecutada: ${cmd.label}`);
      return;
    }

    if (this.pendingVoiceCommand && /\b(cancelar|no)\b/i.test(text)) {
      this.pendingVoiceCommand = null;
      this.#emitStatus('Comando de voz cancelado');
      return;
    }

    const matched = VOICE_COMMAND_MAP.find((item) => item.pattern.test(text));
    if (!matched) {
      this.#emitStatus(`Voz no reconocida ("${text}")`, 'warn');
      return;
    }

    this.pendingVoiceCommand = matched;
    this.#emitStatus(
      `Pendiente confirmar voz: "${matched.label}" · Di "Confirmar" o pulsa Confirmar`,
      'confirm',
      matched
    );
  }

  confirmPendingVoice() {
    if (!this.pendingVoiceCommand) return;
    const cmd = this.pendingVoiceCommand;
    this.pendingVoiceCommand = null;
    this.onCommand?.(cmd.code, INPUT_SOURCES.VOICE, `${cmd.label} (Voz confirmada)`);
    this.#emitStatus(`Voz confirmada y ejecutada: ${cmd.label}`);
  }

  /**
   * Evalúa un gesto con umbral de confianza estricto (Req. 9.3).
   * Gestos ambiguos (confianza < 0.80) se descartan sin mover la excavadora.
   */
  submitGesture(code, confidence, label = 'Gesto') {
    if (this.activeSource !== INPUT_SOURCES.GESTURES) return { accepted: false, reason: 'SOURCE_INACTIVE' };
    if (Number(confidence) < 0.8) {
      this.#emitStatus(`Gesto ambiguo descartado (${Math.round((confidence || 0) * 100)}%)`, 'warn');
      return { accepted: false, reason: 'LOW_CONFIDENCE' };
    }
    if (code === 0 || code === null) {
      this.onStop?.('GESTURE_STOP');
      return { accepted: true };
    }
    this.onCommand?.(Number(code), INPUT_SOURCES.GESTURES, `${label} (Gesto ${Math.round(confidence * 100)}%)`);
    this.#emitStatus(`Gesto ejecutado: ${label}`);
    return { accepted: true };
  }

  #emitStatus(message, level = 'info', pendingCommand = null) {
    this.onStatusChange?.({
      activeSource: this.activeSource,
      message,
      level,
      pendingVoiceCommand: pendingCommand ?? this.pendingVoiceCommand
    });
  }
}
