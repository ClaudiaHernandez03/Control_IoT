/**
 * @file gestures.modality.js
 * @description Modalidad de Control por Visión por Computadora (5.1) integrada en Control_IoT.
 * Usa MediaPipe HandLandmarker en el navegador sobre la cámara web y traduce los 21 landmarks
 * a los códigos v2 reales de la excavadora (1..8, 10, 11 y paro automático 0 al dejar el gesto).
 */

const MEDIAPIPE_BUNDLE_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs';
const MEDIAPIPE_WASM_PATH = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const MEDIAPIPE_MODEL_PATH =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const HAND_CONNECTIONS = Object.freeze([
  [0, 1], [0, 5], [5, 9], [9, 13], [13, 17], [0, 17],
  [1, 2], [2, 3], [3, 4],
  [5, 6], [6, 7], [7, 8],
  [9, 10], [10, 11], [11, 12],
  [13, 14], [14, 15], [15, 16],
  [17, 18], [18, 19], [19, 20]
]);

const STABILITY_FRAMES = 4;

function dist2D(a, b) {
  if (!a || !b) return 0;
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

function getPalmLength(lm) {
  return Math.max(0.001, dist2D(lm[0], lm[9]));
}

function getFingersState(lm) {
  const wrist = lm[0];
  const palmLen = getPalmLength(lm);

  const dIndexTip = dist2D(wrist, lm[8]);
  const dIndexPip = dist2D(wrist, lm[6]);
  const index = dIndexTip > dIndexPip * 1.12 && (lm[8].y < lm[6].y || dIndexTip > palmLen * 1.2);

  const dMiddleTip = dist2D(wrist, lm[12]);
  const dMiddlePip = dist2D(wrist, lm[10]);
  const middle = dMiddleTip > dMiddlePip * 1.12 && (lm[12].y < lm[10].y || dMiddleTip > palmLen * 1.2);

  const dRingTip = dist2D(wrist, lm[16]);
  const dRingPip = dist2D(wrist, lm[14]);
  const ring = dRingTip > dRingPip * 1.12 && (lm[16].y < lm[14].y || dRingTip > palmLen * 1.2);

  const dPinkyTip = dist2D(wrist, lm[20]);
  const dPinkyPip = dist2D(wrist, lm[18]);
  const pinky = dPinkyTip > dPinkyPip * 1.12 && (lm[20].y < lm[18].y || dPinkyTip > palmLen * 1.1);

  const thumbDist = dist2D(lm[4], lm[2]);
  const thumbToMcp5 = dist2D(lm[4], lm[5]);
  const thumb = thumbDist > palmLen * 0.45 && thumbToMcp5 > palmLen * 0.38;

  const count = [thumb, index, middle, ring, pinky].filter(Boolean).length;
  return { thumb, index, middle, ring, pinky, count };
}

function isFist(lm) {
  const f = getFingersState(lm);
  if (f.thumb) return false;
  return f.count === 0 || (!f.index && !f.middle && !f.ring && !f.pinky);
}

function getTiltVector(lm) {
  const dx = lm[9].x - lm[0].x;
  const dy = lm[9].y - lm[0].y;
  const len = Math.max(0.001, Math.hypot(dx, dy));
  return { nx: dx / len, ny: dy / len };
}

function interpretHand(lm, handRole) {
  if (!lm || lm.length < 21) return null;
  if (isFist(lm)) return { code: 0, label: 'Puño (Detener)', continuous: false, isStop: true };

  const f = getFingersState(lm);
  const vec = getTiltVector(lm);
  const pinchRatio = dist2D(lm[4], lm[8]) / getPalmLength(lm);

  // Mano abierta (5 dedos): neutro / detener movimiento previo
  if (f.count >= 5) {
    return { code: 0, label: 'Mano abierta (Neutro)', continuous: false, isStop: true };
  }

  if (handRole === 'Left') {
    if (f.thumb && !f.index && !f.middle && !f.ring && !f.pinky) {
      return { code: 9, label: 'Velocidad', continuous: false };
    }
    if (vec.nx < -0.35) return { code: 3, label: 'Girar izquierda', continuous: true };
    if (vec.nx > 0.35) return { code: 4, label: 'Girar derecha', continuous: true };
    if (f.index && !f.middle && !f.ring && !f.pinky) return { code: 1, label: 'Avanzar', continuous: true };
    if (f.index && f.middle && !f.ring && !f.pinky) return { code: 2, label: 'Retroceder', continuous: true };
    if (f.count === 3 && f.index && f.middle) return { code: 3, label: 'Girar izquierda', continuous: true };
    if (f.count === 4 && !f.thumb) return { code: 4, label: 'Girar derecha', continuous: true };
    return null;
  }

  // Mano derecha: Brazo, Torre, Luz, Sonido y Demo
  if (pinchRatio < 0.28) return { code: 10, label: 'Luz', continuous: false };
  if (f.thumb && f.pinky && !f.middle && !f.ring) return { code: 11, label: 'Sonido', continuous: false };
  if (f.thumb && !f.index && !f.middle && !f.ring && !f.pinky) {
    return { code: 12, label: 'Demo', continuous: true };
  }
  if (vec.nx < -0.32) return { code: 7, label: 'Torre izquierda', continuous: true };
  if (vec.nx > 0.32) return { code: 8, label: 'Torre derecha', continuous: true };
  if (f.index && !f.middle && !f.ring && !f.pinky) return { code: 5, label: 'Brazo arriba', continuous: true };
  if (f.index && f.middle && !f.ring && !f.pinky) return { code: 6, label: 'Brazo abajo', continuous: true };
  if (f.count === 3 && f.index && f.middle) return { code: 7, label: 'Torre izquierda', continuous: true };
  if (f.count === 4 && !f.thumb) return { code: 8, label: 'Torre derecha', continuous: true };
  return null;
}

export class GesturesModality {
  constructor({ videoEl, canvasEl, onCommand, onStop, onUiUpdate }) {
    this.video = videoEl;
    this.canvas = canvasEl;
    this.ctx = canvasEl ? canvasEl.getContext('2d') : null;
    this.onCommand = onCommand;
    this.onStop = onStop;
    this.onUiUpdate = onUiUpdate;

    this.landmarker = null;
    this.stream = null;
    this.active = false;
    this.rafId = null;
    this.lastVideoTime = -1;

    this.candidateKey = null;
    this.candidateCount = 0;
    this.activeCode = null;
    this.noHandFrames = 0;
  }

  async toggle() {
    if (this.active) {
      this.stop();
      return false;
    }
    return this.start();
  }

  async start() {
    if (this.active) return true;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.onUiUpdate?.({ state: 'error', status: 'Cámara no soportada', gestureText: 'Sin cámara', activeCode: null });
      return false;
    }

    this.onUiUpdate?.({ state: 'loading', status: 'Cargando cámara e IA…', gestureText: 'Inicializando…', activeCode: null });

    try {
      await this.#ensureLandmarker();
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 360 } },
        audio: false
      });

      if (this.video) {
        this.video.srcObject = this.stream;
        await this.video.play();
      }

      this.active = true;
      this.lastVideoTime = -1;
      this.candidateKey = null;
      this.candidateCount = 0;
      this.activeCode = null;
      this.noHandFrames = 0;

      this.onUiUpdate?.({ state: 'ready', status: 'En línea', gestureText: 'Muestra tu mano', activeCode: null });
      this.#loop();
      return true;
    } catch (err) {
      this.stop();
      this.onUiUpdate?.({
        state: 'error',
        status: 'Permiso o cámara no disponible',
        gestureText: err?.message || 'Error de cámara',
        activeCode: null
      });
      return false;
    }
  }

  calibrate() {
    this.candidateKey = null;
    this.candidateCount = 0;
    this.noHandFrames = 0;
    if (this.activeCode !== null) {
      this.activeCode = null;
      this.onStop?.('GESTURE_CALIBRATE');
    }
    this.onUiUpdate?.({
      state: this.active ? 'ready' : 'idle',
      status: this.active ? 'Calibrado · En línea' : 'Calibrado',
      gestureText: this.active ? 'Referencia reiniciada' : 'Cámara apagada',
      activeCode: null
    });
  }

  stop() {
    const wasMoving = this.activeCode !== null && this.activeCode !== 0;
    this.active = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => {
        try { t.stop(); } catch {}
      });
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
    }
    if (this.ctx && this.canvas) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.candidateKey = null;
    this.candidateCount = 0;
    this.activeCode = null;
    if (wasMoving) {
      this.onStop?.('GESTURE_STOP');
    }
    this.onUiUpdate?.({ state: 'idle', status: 'Inactiva', gestureText: 'Toca Activar cámara', activeCode: null });
  }

  async #ensureLandmarker() {
    if (this.landmarker) return;
    const vision = await import(MEDIAPIPE_BUNDLE_URL);
    const fileset = await vision.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_PATH);
    try {
      this.landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MEDIAPIPE_MODEL_PATH, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.65,
        minHandPresenceConfidence: 0.65,
        minTrackingConfidence: 0.6
      });
    } catch {
      this.landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MEDIAPIPE_MODEL_PATH, delegate: 'CPU' },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.65,
        minHandPresenceConfidence: 0.65,
        minTrackingConfidence: 0.6
      });
    }
  }

  #loop() {
    if (!this.active) return;
    if (this.video && this.video.readyState >= 2 && this.landmarker) {
      const now = performance.now();
      if (this.video.currentTime !== this.lastVideoTime) {
        this.lastVideoTime = this.video.currentTime;
        const result = this.landmarker.detectForVideo(this.video, now);
        this.#drawAndInterpret(result);
      }
    }
    this.rafId = requestAnimationFrame(() => this.#loop());
  }

  #drawAndInterpret(result) {
    if (this.canvas && this.video && this.ctx) {
      const w = this.video.videoWidth || 640;
      const h = this.video.videoHeight || 360;
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
      }
      this.ctx.clearRect(0, 0, w, h);
    }

    const landmarksList = result?.landmarks || [];
    const handednessList = result?.handednesses || [];

    if (!landmarksList.length) {
      this.noHandFrames += 1;
      if (this.noHandFrames >= 5 && this.activeCode !== null) {
        this.activeCode = null;
        this.candidateKey = null;
        this.candidateCount = 0;
        this.onStop?.('GESTURE_NO_HAND');
        this.onUiUpdate?.({ state: 'ready', status: 'En línea', gestureText: 'Sin mano · Detenido', activeCode: null });
      }
      return;
    }

    this.noHandFrames = 0;
    let chosenCmd = null;

    landmarksList.forEach((lm, idx) => {
      const mpLabel = handednessList[idx]?.[0]?.categoryName || 'Right';
      // En vista espejo frontal, la etiqueta MediaPipe invertida coincide con la mano física del usuario
      const physicalRole = mpLabel === 'Right' ? 'Left' : 'Right';
      this.#drawLandmarks(lm);
      const parsed = interpretHand(lm, physicalRole);
      if (parsed && (!chosenCmd || (chosenCmd.isStop && !parsed.isStop))) {
        chosenCmd = parsed;
      }
    });

    if (!chosenCmd) {
      if (this.activeCode !== null) {
        this.activeCode = null;
        this.onStop?.('GESTURE_NEUTRAL');
      }
      this.onUiUpdate?.({ state: 'ready', status: 'En línea', gestureText: 'Gesto neutro', activeCode: null });
      return;
    }

    const key = `${chosenCmd.code}:${chosenCmd.label}`;
    if (key === this.candidateKey) {
      this.candidateCount += 1;
    } else {
      this.candidateKey = key;
      this.candidateCount = 1;
    }

    if (this.candidateCount < STABILITY_FRAMES) return;

    if (chosenCmd.isStop) {
      if (this.activeCode !== null) {
        this.activeCode = null;
        this.onStop?.('GESTURE_RELEASE');
      }
      this.onUiUpdate?.({ state: 'ready', status: 'En línea', gestureText: chosenCmd.label, activeCode: null });
      return;
    }

    if (this.activeCode !== chosenCmd.code) {
      this.activeCode = chosenCmd.code;
      this.onCommand?.(chosenCmd.code, chosenCmd.label, { continuous: chosenCmd.continuous });
      this.onUiUpdate?.({
        state: 'moving',
        status: 'En línea',
        gestureText: chosenCmd.label,
        activeCode: chosenCmd.code
      });
    }
  }

  #drawLandmarks(lm) {
    if (!this.ctx || !this.canvas) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const ctx = this.ctx;

    ctx.save();
    ctx.strokeStyle = 'rgba(192, 132, 252, 0.85)';
    ctx.lineWidth = 2.5;
    ctx.shadowColor = '#a855f7';
    ctx.shadowBlur = 10;

    for (const [i, j] of HAND_CONNECTIONS) {
      const a = lm[i];
      const b = lm[j];
      ctx.beginPath();
      ctx.moveTo((1 - a.x) * w, a.y * h);
      ctx.lineTo((1 - b.x) * w, b.y * h);
      ctx.stroke();
    }

    for (let i = 0; i < lm.length; i += 1) {
      const p = lm[i];
      const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
      ctx.beginPath();
      ctx.fillStyle = isTip ? '#ffffff' : '#d8b4fe';
      ctx.arc((1 - p.x) * w, p.y * h, isTip ? 4.5 : 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}
