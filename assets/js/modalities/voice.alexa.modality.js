/**
 * @file voice.alexa.modality.js
 * @description Modalidad de Control por Voz tipo Alexa integrada en la plataforma unificada.
 * Usa VAD adaptativo sobre el micrófono real + Groq Whisper (/voice/interpret) + respuestas habladas.
 */

import { APP_CONFIG } from '../config/api.config.js';

const VOICE_SERVICE_INTERPRET_URL = `${APP_CONFIG.API_BASE_URL}/voice/interpret`;
const WAKE_WORD_REGEX = /\b(excavadora?|escavadora?|ex\s*cabadora|es\s*cavadora)\b/i;
const DIRECT_STOP_REGEX = /\b(para|parar|detente|detener|deten|alto|stop)\b/i;

const SYMBOLIC_TO_V2_CODE = Object.freeze({
  AVANZAR: { code: 1, label: 'Avanzar', spoken: 'Avanzando', continuous: true },
  RETROCEDER: { code: 2, label: 'Retroceder', spoken: 'Retrocediendo', continuous: true },
  GIRAR_IZQUIERDA: { code: 3, label: 'Girar izquierda', spoken: 'Girando a la izquierda', continuous: true },
  GIRAR_DERECHA: { code: 4, label: 'Girar derecha', spoken: 'Girando a la derecha', continuous: true },
  MOVER_BRAZO_ARRIBA: { code: 5, label: 'Mover brazo arriba', spoken: 'Subiendo el brazo', continuous: true },
  MOVER_BRAZO_ABAJO: { code: 6, label: 'Mover brazo abajo', spoken: 'Bajando el brazo', continuous: true },
  GIRAR_TORRE_IZQUIERDA: { code: 7, label: 'Girar torre izquierda', spoken: 'Girando la torre a la izquierda', continuous: true },
  GIRAR_TORRE_DERECHA: { code: 8, label: 'Girar torre derecha', spoken: 'Girando la torre a la derecha', continuous: true },
  VELOCIDAD: { code: 9, label: 'Velocidad', spoken: 'Cambiando velocidad', continuous: false },
  LUZ: { code: 10, label: 'Luz', spoken: 'Activando luz', continuous: false },
  SONIDO: { code: 11, label: 'Sonido', spoken: 'Activando sonido', continuous: false },
  DEMO: { code: 12, label: 'Demo', spoken: 'Iniciando demo', continuous: true },
  DETENER: { code: 0, label: 'Detener', spoken: 'Detenido', continuous: false }
});

const DEMO_NUMBER_WORDS = Object.freeze({
  uno: 1, una: 1, primero: 1, primera: 1,
  dos: 2, segundo: 2, segunda: 2,
  tres: 3, tercero: 3, tercera: 3,
  cuatro: 4, cuarto: 4, cuarta: 4,
  cinco: 5, quinto: 5, quinta: 5
});

function extractDemoCommandFromSpeech(norm) {
  if (!/\b(demo|demostracion)\b/i.test(norm)) return null;
  let demoNumber = null;
  const digitMatch = norm.match(/\b(?:demo|demostracion)\s*(?:numero\s*)?(\d+)\b/i) || norm.match(/\b(\d+)\b/);
  if (digitMatch) {
    demoNumber = Number(digitMatch[1]);
  } else {
    for (const [word, num] of Object.entries(DEMO_NUMBER_WORDS)) {
      if (new RegExp(`\\b${word}\\b`, 'i').test(norm)) {
        demoNumber = num;
        break;
      }
    }
  }
  const suffix = demoNumber ? ` ${demoNumber}` : '';
  return {
    code: 12,
    label: `Demo${suffix}`,
    spoken: `Iniciando demo${suffix}`,
    continuous: true,
    demoNumber
  };
}

function normalizeSpeech(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function speakVoicePhrase(text = 'Te escucho') {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setTimeout(resolve, 250);
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'es-MX';
      utter.rate = 1.08;
      let doneFlag = false;
      const done = () => {
        if (doneFlag) return;
        doneFlag = true;
        resolve();
      };
      utter.onend = done;
      utter.onerror = done;
      setTimeout(done, 1500);
      window.speechSynthesis.speak(utter);
    } catch {
      resolve();
    }
  });
}

export class UnifiedVoiceModality {
  constructor({ onCommand, onStop, onUiUpdate }) {
    this.onCommand = onCommand;
    this.onStop = onStop;
    this.onUiUpdate = onUiUpdate;

    this.active = false;
    this.paused = false;
    this.phase = 'wake'; // 'wake' | 'command' | 'moving'
    this.stream = null;
    this.audioContext = null;
    this.analyser = null;
    this.rafId = null;
    this.recorder = null;
    this.chunks = [];
    this.isCapturing = false;
    this.captureStartedAt = 0;
    this.lastSpeechAt = 0;
    this.speechFrames = 0;
    this.noiseFloor = 0.003;
    this.zeroFrames = 0;
    this.retriedRawAudio = false;
    this.abortController = null;
    this.fastStopRec = null;
  }

  async toggle() {
    if (this.active) {
      this.stop();
      return false;
    }
    return this.start();
  }

  async start({ rawAudio = false } = {}) {
    if (this.active) return true;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      this.onUiUpdate?.({ state: 'error', status: 'Micrófono no soportado' });
      return false;
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: rawAudio
          ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
          : { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
    } catch (err) {
      this.onUiUpdate?.({ state: 'error', status: `Permiso de micrófono requerido (${err?.name || 'Error'})` });
      return false;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      this.stop();
      return false;
    }

    this.audioContext = new AudioCtx();
    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }
    const source = this.audioContext.createMediaStreamSource(this.stream);
    this.analyser = this.audioContext.createAnalyser();
    this.analyser.fftSize = 256;
    source.connect(this.analyser);

    this.active = true;
    this.paused = false;
    this.phase = 'wake';
    this.zeroFrames = 0;
    this.onUiUpdate?.({ state: 'listening', status: 'Esperando "Excavadora"…' });
    this.#loop();
    return true;
  }

  stop() {
    this.active = false;
    this.paused = false;
    this.phase = 'wake';
    this.#stopFastStopListener();
    this.abortController?.abort();
    this.abortController = null;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    if (this.recorder && this.recorder.state !== 'inactive') {
      try { this.recorder.stop(); } catch {}
    }
    this.recorder = null;
    this.isCapturing = false;
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        try { t.stop(); } catch {}
      }
      this.stream = null;
    }
    if (this.audioContext) {
      try { this.audioContext.close(); } catch {}
      this.audioContext = null;
    }
    this.analyser = null;
    this.onUiUpdate?.({ state: 'idle', status: 'Micrófono listo' });
  }

  #loop() {
    const buffer = new Uint8Array(this.analyser.frequencyBinCount);
    const tick = () => {
      if (!this.active || !this.analyser) return;
      this.analyser.getByteTimeDomainData(buffer);

      let sum = 0;
      for (let i = 0; i < buffer.length; i += 1) {
        const c = (buffer[i] - 128) / 128;
        sum += c * c;
      }
      const rms = Math.sqrt(sum / buffer.length);

      if (!this.paused) {
        this.onUiUpdate?.({ waveform: buffer, rms });
        if (rms < 0.0002) {
          this.zeroFrames += 1;
          if (this.zeroFrames === 90 && !this.retriedRawAudio) {
            this.retriedRawAudio = true;
            this.stop();
            this.start({ rawAudio: true });
            return;
          }
          if (this.zeroFrames === 180) {
            const label = this.stream?.getAudioTracks()[0]?.label || 'Micrófono';
            this.onUiUpdate?.({ state: 'error', status: `"${label}" en silencio (0%)` });
          }
        } else {
          this.zeroFrames = 0;
        }
        this.#processVad(rms);
      }

      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  #processVad(rms) {
    const now = performance.now();
    const speechThreshold = Math.max(0.0065, Math.min(0.022, this.noiseFloor * 2.4));
    const sustainThreshold = Math.max(0.0045, Math.min(0.015, this.noiseFloor * 1.7));

    if (!this.isCapturing) {
      if (rms >= speechThreshold) {
        this.speechFrames += 1;
        if (this.speechFrames >= 2) {
          this.speechFrames = 0;
          this.#beginCapture();
        }
      } else {
        this.speechFrames = 0;
        this.noiseFloor = Math.max(0.0015, Math.min(0.012, this.noiseFloor * 0.96 + rms * 0.04));
      }
      return;
    }

    if (rms >= sustainThreshold) {
      this.lastSpeechAt = now;
    }
    const elapsed = now - this.captureStartedAt;
    const silenceElapsed = now - this.lastSpeechAt;
    const minDuration = this.phase === 'moving' ? 320 : 420;
    const maxSilence = this.phase === 'moving' ? 360 : 480;
    const maxDuration = this.phase === 'moving' ? 2400 : 3500;
    if ((elapsed >= minDuration && silenceElapsed >= maxSilence) || elapsed >= maxDuration) {
      if (this.recorder && this.recorder.state !== 'inactive') {
        try { this.recorder.stop(); } catch {}
      }
    }
  }

  #beginCapture() {
    if (!this.stream || this.isCapturing) return;
    this.chunks = [];
    this.captureStartedAt = performance.now();
    this.lastSpeechAt = this.captureStartedAt;
    this.isCapturing = true;

    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(
      (m) => typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(m)
    ) || '';

    try {
      this.recorder = mime ? new MediaRecorder(this.stream, { mimeType: mime }) : new MediaRecorder(this.stream);
    } catch {
      this.isCapturing = false;
      return;
    }

    this.recorder.addEventListener('dataavailable', (e) => {
      if (e.data && e.data.size > 0) this.chunks.push(e.data);
    });

    this.recorder.addEventListener('stop', async () => {
      const durationMs = Math.max(0, Math.round(performance.now() - this.captureStartedAt));
      const mimeType = (this.recorder?.mimeType || mime || 'audio/webm').split(';')[0].trim();
      const chunksCopy = [...this.chunks];
      this.recorder = null;
      this.chunks = [];
      this.isCapturing = false;

      if (!this.active || this.paused || chunksCopy.length === 0 || durationMs < 240) return;

      const blob = new Blob(chunksCopy, { type: mimeType });
      if (blob.size === 0 || blob.size > 2 * 1024 * 1024) return;

      this.paused = true;
      await this.#handleUtterance(blob, mimeType, durationMs);
    });

    this.recorder.start(100);
  }

  async #handleUtterance(blob, mimeType, durationMs) {
    this.onUiUpdate?.({
      state: this.phase === 'command' ? 'awake' : 'listening',
      status: this.phase === 'command' ? 'Interpretando orden…' : 'Analizando voz…'
    });

    const formData = new FormData();
    formData.append('provider', 'groq');
    formData.append('duracion_audio_ms', String(durationMs));
    formData.append('audio', blob, `cmd.${mimeType.split('/')[1] || 'webm'}`);

    this.abortController = new AbortController();
    let payload = null;
    try {
      const resp = await fetch(VOICE_SERVICE_INTERPRET_URL, {
        method: 'POST',
        body: formData,
        signal: this.abortController.signal
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      payload = await resp.json();
    } catch (err) {
      if (err?.name !== 'AbortError') {
        this.onUiUpdate?.({ state: 'error', status: `Error IA: ${err?.message || 'Red'}` });
      }
      if (this.active) this.paused = false;
      return;
    }

    if (!this.active) return;

    const transcript = String(payload?.transcripcion || '').trim();
    const norm = normalizeSpeech(transcript);
    let cmdInfo = payload?.valido && payload?.codigo ? SYMBOLIC_TO_V2_CODE[payload.codigo] : null;
    if ((!cmdInfo || cmdInfo.code === 12) && !DIRECT_STOP_REGEX.test(norm)) {
      const demoFallback = extractDemoCommandFromSpeech(norm);
      if (demoFallback) cmdInfo = demoFallback;
    }

    if (this.phase === 'wake') {
      if (!WAKE_WORD_REGEX.test(norm)) {
        this.onUiUpdate?.({ state: 'listening', status: 'Esperando "Excavadora"…', transcript });
        this.paused = false;
        return;
      }

      if (cmdInfo) {
        await this.#executeCommand(cmdInfo, transcript);
        return;
      }

      this.phase = 'command';
      this.onUiUpdate?.({ state: 'awake', status: '¡Te escucho! Di tu orden…', transcript });
      await speakVoicePhrase('Te escucho');
      if (this.active) this.paused = false;
      return;
    }

    if (this.phase === 'moving') {
      if (DIRECT_STOP_REGEX.test(norm) || payload?.codigo === 'DETENER') {
        this.#triggerEmergencyVoiceStop(transcript);
        return;
      }

      if (cmdInfo) {
        await this.#executeCommand(cmdInfo, transcript);
        return;
      }

      if (WAKE_WORD_REGEX.test(norm)) {
        this.phase = 'command';
        this.onUiUpdate?.({ state: 'awake', status: '¡Te escucho! Di tu orden…', transcript });
        await speakVoicePhrase('Te escucho');
      }
      if (this.active) this.paused = false;
      return;
    }

    if (DIRECT_STOP_REGEX.test(norm) || payload?.codigo === 'DETENER') {
      this.onStop?.('VOZ_DETENER');
      this.phase = 'wake';
      this.onUiUpdate?.({ state: 'listening', status: 'Detenido · Di "Excavadora"…', transcript, command: null });
      await speakVoicePhrase('Detenido');
      if (this.active) this.paused = false;
      return;
    }

    if (!cmdInfo) {
      this.phase = 'wake';
      this.onUiUpdate?.({ state: 'listening', status: 'No entendí. Di "Excavadora"…', transcript });
      if (this.active) this.paused = false;
      return;
    }

    await this.#executeCommand(cmdInfo, transcript);
  }

  async #executeCommand(cmdInfo, transcript) {
    if (cmdInfo.code === 0) {
      this.#stopFastStopListener();
      this.onStop?.('VOZ_DETENER');
      this.phase = 'wake';
      this.onUiUpdate?.({ state: 'listening', status: 'Detenido · Di "Excavadora"…', transcript, command: cmdInfo });
      await speakVoicePhrase(cmdInfo.spoken);
    } else {
      this.onCommand?.(cmdInfo.code, cmdInfo.label, {
        demoNumber: cmdInfo.demoNumber ?? null,
        continuous: Boolean(cmdInfo.continuous)
      });
      this.phase = cmdInfo.continuous ? 'moving' : 'wake';
      this.onUiUpdate?.({
        state: cmdInfo.continuous ? 'moving' : 'listening',
        status: cmdInfo.continuous ? `Ejecutando: ${cmdInfo.label}` : 'Esperando "Excavadora"…',
        transcript,
        command: cmdInfo
      });
      if (cmdInfo.continuous) {
        this.#startFastStopListener();
        // No bloquear la escucha mientras habla para poder decir "Para" al instante
        speakVoicePhrase(cmdInfo.spoken);
      } else {
        this.#stopFastStopListener();
        await speakVoicePhrase(cmdInfo.spoken);
      }
    }
    if (this.active) this.paused = false;
  }

  #triggerEmergencyVoiceStop(transcript = 'Detener') {
    this.#stopFastStopListener();
    this.abortController?.abort();
    if (this.recorder && this.recorder.state !== 'inactive') {
      try { this.recorder.stop(); } catch {}
    }
    this.onStop?.('VOZ_DETENER_RAPIDO');
    this.phase = 'wake';
    this.onUiUpdate?.({
      state: 'listening',
      status: 'Detenido · Di "Excavadora"…',
      transcript,
      command: null
    });
    speakVoicePhrase('Detenido');
    if (this.active) this.paused = false;
  }

  #startFastStopListener() {
    if (this.fastStopRec || !this.active) return;
    const SpeechRec = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (!SpeechRec) return;

    try {
      const rec = new SpeechRec();
      rec.lang = 'es-MX';
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (event) => {
        if (!this.active || this.phase !== 'moving') return;
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const text = event.results[i]?.[0]?.transcript || '';
          const norm = normalizeSpeech(text);
          if (DIRECT_STOP_REGEX.test(norm)) {
            this.#triggerEmergencyVoiceStop(text.trim());
            return;
          }
        }
      };
      rec.onerror = () => {};
      rec.onend = () => {
        if (this.fastStopRec === rec) {
          this.fastStopRec = null;
          if (this.active && this.phase === 'moving') {
            this.#startFastStopListener();
          }
        }
      };
      this.fastStopRec = rec;
      rec.start();
    } catch {
      this.fastStopRec = null;
    }
  }

  #stopFastStopListener() {
    if (!this.fastStopRec) return;
    const rec = this.fastStopRec;
    this.fastStopRec = null;
    try {
      rec.onresult = null;
      rec.onend = null;
      rec.abort();
    } catch {}
  }
}
