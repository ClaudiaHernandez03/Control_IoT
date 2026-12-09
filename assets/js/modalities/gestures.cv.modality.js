/**
 * @file gestures.cv.modality.js
 * @description Modalidad de Control por Visión Artificial (MediaPipe HandLandmarker)
 * integrada en la plataforma unificada con el mapeo de IDs v2 (1..8 + 0 Detener).
 */

const MEDIAPIPE_WASM_PATH = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const MEDIAPIPE_MODEL_PATH =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const HAND_CONNECTIONS = [
  [0, 1], [0, 5], [5, 9], [9, 13], [13, 17], [0, 17],
  [1, 2], [2, 3], [3, 4],
  [5, 6], [6, 7], [7, 8],
  [9, 10], [10, 11], [11, 12],
  [13, 14], [14, 15], [15, 16],
  [17, 18], [18, 19], [19, 20]
];

function dist(a, b) {
  if (!a || !b) return 0;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function interpretHandGesture(landmarks, handedness = 'Left') {
  if (!landmarks || landmarks.length < 21) {
    return { gesture: 'SIN_MANO', code: null, label: 'Sin mano', confidence: 0 };
  }

  const wrist = landmarks[0];
  const palmLen = Math.max(0.001, dist(wrist, landmarks[9]));

  const index = dist(wrist, landmarks[8]) > dist(wrist, landmarks[6]) * 1.12;
  const middle = dist(wrist, landmarks[12]) > dist(wrist, landmarks[10]) * 1.12;
  const ring = dist(wrist, landmarks[16]) > dist(wrist, landmarks[14]) * 1.12;
  const pinky = dist(wrist, landmarks[20]) > dist(wrist, landmarks[18]) * 1.12;
  const thumb = dist(landmarks[4], landmarks[2]) > palmLen * 0.45 && dist(landmarks[4], landmarks[5]) > palmLen * 0.38;

  const count = [thumb, index, middle, ring, pinky].filter(Boolean).length;

  // Puño cerrado -> Detener (#0)
  if (!thumb && !index && !middle && !ring && !pinky) {
    return { gesture: 'PUÑO_CERRADO', code: 0, label: 'Detener (Puño)', confidence: 0.96 };
  }

  // Mano abierta (4-5 dedos) -> Detener suave / Neutral (#0)
  if (count >= 4) {
    return { gesture: 'MANO_ABIERTA', code: 0, label: 'Neutral / Detener', confidence: 0.92 };
  }

  const dx = landmarks[9].x - wrist.x;
  const dy = landmarks[9].y - wrist.y;
  const len = Math.max(0.001, Math.hypot(dx, dy));
  const nx = dx / len;

  const isRightHand = String(handedness).toLowerCase() === 'right';

  // Inclinación lateral marcada -> Girar Orugas (Izq #3 / Der #4) o Torre (#7 / #8)
  if (nx < -0.35) {
    return isRightHand
      ? { gesture: 'TORRE_IZQUIERDA', code: 7, label: 'Girar torre izquierda', confidence: 0.88 }
      : { gesture: 'INCLINACION_IZQUIERDA', code: 3, label: 'Girar izquierda', confidence: 0.9 };
  }
  if (nx > 0.35) {
    return isRightHand
      ? { gesture: 'TORRE_DERECHA', code: 8, label: 'Girar torre derecha', confidence: 0.88 }
      : { gesture: 'INCLINACION_DERECHA', code: 4, label: 'Girar derecha', confidence: 0.9 };
  }

  // 1 dedo (Índice) -> Avanzar (#1) o Brazo Arriba (#5) si es mano derecha
  if (index && !middle && !ring && !pinky) {
    return isRightHand
      ? { gesture: 'BRAZO_ARRIBA', code: 5, label: 'Mover brazo arriba', confidence: 0.94 }
      : { gesture: '1_DEDO_AVANZAR', code: 1, label: 'Avanzar', confidence: 0.95 };
  }

  // 2 dedos (Índice + Medio) -> Retroceder (#2) o Brazo Abajo (#6) si es mano derecha
  if (index && middle && !ring && !pinky) {
    return isRightHand
      ? { gesture: 'BRAZO_ABAJO', code: 6, label: 'Mover brazo abajo', confidence: 0.94 }
      : { gesture: '2_DEDOS_RETROCEDER', code: 2, label: 'Retroceder', confidence: 0.95 };
  }

  return { gesture: 'AMBIGUO', code: null, label: 'Gesto no asignado', confidence: 0.5 };
}

export class UnifiedGesturesModality {
  constructor({ videoEl, canvasEl, onCommand, onStop, onUiUpdate }) {
    this.videoEl = videoEl;
    this.canvasEl = canvasEl;
    this.ctx = canvasEl ? canvasEl.getContext('2d') : null;
    this.onCommand = onCommand;
    this.onStop = onStop;
    this.onUiUpdate = onUiUpdate;

    this.landmarker = null;
    this.stream = null;
    this.active = false;
    this.rafId = null;
    this.lastVideoTime = -1;
    this.lastSentCode = null;
    this.candidateCode = null;
    this.candidateSince = 0;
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
    if (!navigator.mediaDevices?.getUserMedia || !this.videoEl || !this.canvasEl) {
      this.onUiUpdate?.({ status: 'Cámara no disponible en este navegador', gesture: '—', confidence: 0 });
      return false;
    }

    this.onUiUpdate?.({ status: 'Cargando MediaPipe Hands…', gesture: 'Inicializando', confidence: 0 });

    try {
      if (!this.landmarker) {
        const vision = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
        const fileset = await vision.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_PATH);
        this.landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MEDIAPIPE_MODEL_PATH, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numHands: 1,
          minHandDetectionConfidence: 0.55,
          minHandPresenceConfidence: 0.55,
          minTrackingConfidence: 0.55
        });
      }

      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false
      });
      this.videoEl.srcObject = this.stream;
      await this.videoEl.play();
    } catch (err) {
      this.stop();
      this.onUiUpdate?.({ status: `Error cámara/MediaPipe: ${err?.message || err}`, gesture: '—', confidence: 0 });
      return false;
    }

    this.active = true;
    this.lastVideoTime = -1;
    this.lastSentCode = null;
    this.candidateCode = null;
    this.onUiUpdate?.({ status: 'Cámara activa · Muestra tu mano', gesture: 'Esperando mano', confidence: 0 });
    this.#loop();
    return true;
  }

  stop() {
    this.active = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        try { t.stop(); } catch {}
      }
      this.stream = null;
    }
    if (this.videoEl) this.videoEl.srcObject = null;
    if (this.ctx && this.canvasEl) {
      this.ctx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
    }
    this.lastSentCode = null;
    this.candidateCode = null;
    this.onUiUpdate?.({ status: 'Cámara apagada', gesture: '—', confidence: 0 });
  }

  #loop() {
    const tick = () => {
      if (!this.active || !this.videoEl || !this.landmarker) return;
      if (this.videoEl.readyState >= 2 && this.videoEl.currentTime !== this.lastVideoTime) {
        this.lastVideoTime = this.videoEl.currentTime;
        const results = this.landmarker.detectForVideo(this.videoEl, performance.now());
        this.#handleResults(results);
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  #handleResults(results) {
    const landmarks = results?.landmarks?.[0] || null;
    const handedness = results?.handednesses?.[0]?.[0]?.categoryName || 'Left';
    this.#drawLandmarks(landmarks);

    if (!landmarks) {
      if (this.lastSentCode !== null && this.lastSentCode !== 0) {
        this.lastSentCode = 0;
        this.onStop?.('MANO_RETIRADA');
      }
      this.candidateCode = null;
      this.onUiUpdate?.({ status: 'Sin mano detectada', gesture: 'Ninguno', confidence: 0 });
      return;
    }

    const res = interpretHandGesture(landmarks, handedness);
    this.onUiUpdate?.({
      status: res.code !== null ? `${res.label}` : 'Gesto ambiguo',
      gesture: res.label,
      confidence: res.confidence
    });

    if (res.code === null || res.confidence < 0.8) {
      this.candidateCode = null;
      return;
    }

    const now = performance.now();
    if (this.candidateCode !== res.code) {
      this.candidateCode = res.code;
      this.candidateSince = now;
      return;
    }

    // Estabilidad mínima de 250ms antes de enviar
    if (now - this.candidateSince >= 250 && this.lastSentCode !== res.code) {
      this.lastSentCode = res.code;
      if (res.code === 0) {
        this.onStop?.(`GESTO_${res.gesture}`);
      } else {
        this.onCommand?.(res.code, res.label);
      }
    }
  }

  #drawLandmarks(landmarks) {
    if (!this.ctx || !this.canvasEl || !this.videoEl) return;
    const w = this.canvasEl.width;
    const h = this.canvasEl.height;
    this.ctx.clearRect(0, 0, w, h);
    if (!landmarks) return;

    this.ctx.strokeStyle = '#a855f7';
    this.ctx.lineWidth = 2.5;
    for (const [i, j] of HAND_CONNECTIONS) {
      const p1 = landmarks[i];
      const p2 = landmarks[j];
      this.ctx.beginPath();
      this.ctx.moveTo(p1.x * w, p1.y * h);
      this.ctx.lineTo(p2.x * w, p2.y * h);
      this.ctx.stroke();
    }

    this.ctx.fillStyle = '#fbbf24';
    for (const p of landmarks) {
      this.ctx.beginPath();
      this.ctx.arc(p.x * w, p.y * h, 4, 0, Math.PI * 2);
      this.ctx.fill();
    }
  }
}
