/**
 * @file digital.twin.controller.js
 * @description Orquestador del visor 3D Three.js del Gemelo Digital (Práctica 5.4).
 * Compone:
 *   - `twin-model.js` (geometría fiel 970 TOP, nodos estables, pistones y luces)
 *   - `twin-motion.js` (cinemática diferencial, límites 310°, delta acotado)
 *   - `twin-sync.js` (deduplicación WSS, latencia, pose estimada y reconexión segura)
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildExcavator970Model, PHYSICAL_SPECS } from './twin-model.js';
import { TwinMotionEngine } from './twin-motion.js';
import { TwinSyncManager } from './twin-sync.js';

export const TWIN_MODES = Object.freeze({
  DEMO: 'DEMO', // Predeterminado seguro (simulación local sin tráfico físico)
  REAL: 'REAL', // Requiere armado explícito + API + WSS en línea
  STOP: 'STOP'  // Paro de emergencia
});

const CAMERA_PRESETS = Object.freeze({
  iso: { pos: [2.8, 2.0, 3.0], target: [0, 0.55, 0.25] },
  side: { pos: [3.4, 1.25, 0.15], target: [0, 0.55, 0.25] },
  arm: { pos: [1.6, 1.35, 2.4], target: [0.15, 0.72, 0.85] },
  top: { pos: [0.01, 4.2, 0.01], target: [0, 0.4, 0.2] }
});

export class DigitalTwinController {
  constructor({ vehicleId = 1, onTelemetryUpdate = null, onStatusLog = null } = {}) {
    this.onTelemetryUpdate = onTelemetryUpdate;
    this.onStatusLog = onStatusLog;

    this.motion = new TwinMotionEngine();
    this.sync = new TwinSyncManager({ vehicleId });

    this.canvasHost = null;
    this.miniSlot = null;
    this.fullSlot = null;
    this.currentSlot = 'mini';

    this.webglAvailable = false;
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.controls = null;
    this.model = null;
    this.resizeObserver = null;
    this.rafId = null;

    this.lastFrameTime = performance.now();
    this.elapsedTime = 0;
    this.lastTelemetryEmit = 0;
    this.fpsFrames = 0;
    this.fpsLastCheck = performance.now();
    this.currentFps = 0;

    this.operationalState = {
      mode: TWIN_MODES.DEMO, // DEMO predeterminado (Req. 9.1)
      realArmed: false,
      wsConnected: false,
      apiAvailable: false,
      lastCommandName: 'En espera (DEMO local)',
      lastCommandCode: null,
      lastOrigin: 'Simulador Local',
      safetyLocked: false,
      safetyMessage: 'Modo DEMO local activo · Sin tráfico físico a la excavadora'
    };
  }

  init({ miniSlotId = 'twin-mini-slot', fullSlotId = 'twin-full-slot' } = {}) {
    this.miniSlot = document.getElementById(miniSlotId);
    this.fullSlot = document.getElementById(fullSlotId);
    if (!this.miniSlot && !this.fullSlot) return;

    this.canvasHost = document.createElement('div');
    this.canvasHost.className = 'twin-canvas-host';

    try {
      this.#initThreeScene();
      this.webglAvailable = true;
    } catch (error) {
      this.webglAvailable = false;
      this.#renderFallbackNotice(error?.message || 'WebGL no disponible');
      return;
    }

    this.mountToSlot('mini');
    this.#bindResizeObserver();
    this.#startLoop();
    this.#emitTelemetry(true);
  }

  #initThreeScene() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x090b14);
    this.scene.fog = new THREE.FogExp2(0x090b14, 0.06);

    this.camera = new THREE.PerspectiveCamera(42, 16 / 10, 0.1, 45);
    this.camera.position.set(...CAMERA_PRESETS.iso.pos);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;

    this.canvasHost.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.04;
    this.controls.minDistance = 1.5;
    this.controls.maxDistance = 8.5;
    this.controls.target.set(...CAMERA_PRESETS.iso.target);
    this.controls.update();

    this.#buildEnvironment();

    this.model = buildExcavator970Model();
    this.scene.add(this.model.root);
    this.#syncModelToMotion();
  }

  #buildEnvironment() {
    const hemiLight = new THREE.HemisphereLight(0xd8b4fe, 0x1e1b2e, 0.9);
    this.scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.9);
    keyLight.position.set(4.5, 7.0, 4.2);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 1024;
    keyLight.shadow.mapSize.height = 1024;
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 18;
    const d = 4.2;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xa855f7, 0.9);
    rimLight.position.set(-4, 3.2, -4);
    this.scene.add(rimLight);

    const floorGeo = new THREE.CircleGeometry(5.5, 48);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x0f1220,
      metalness: 0.32,
      roughness: 0.8
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.receiveShadow = true;
    this.scene.add(floor);

    const grid = new THREE.GridHelper(10, 20, 0x7c3aed, 0x241d3d);
    grid.position.y = 0.004;
    this.scene.add(grid);

    const ringGeo = new THREE.RingGeometry(2.75, 2.83, 64);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x9333ea,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide
    });
    const safetyRing = new THREE.Mesh(ringGeo, ringMat);
    safetyRing.position.y = 0.008;
    this.scene.add(safetyRing);
  }

  #renderFallbackNotice(reason) {
    if (!this.miniSlot) return;
    const fallback = this.miniSlot.querySelector('.twin-fallback-img');
    if (fallback) fallback.hidden = false;
    this.onStatusLog?.(`Modo 3D en respaldo visual (${reason})`, 'warn');
  }

  mountToSlot(slotName) {
    if (!this.webglAvailable || !this.canvasHost) return;
    const targetSlot = slotName === 'full' ? this.fullSlot : this.miniSlot;
    if (!targetSlot) return;
    this.currentSlot = slotName;

    const miniFallback = this.miniSlot?.querySelector('.twin-fallback-img');
    if (miniFallback) miniFallback.hidden = true;

    if (this.canvasHost.parentElement !== targetSlot) {
      targetSlot.appendChild(this.canvasHost);
    }
    this.resizeToHost();
  }

  #bindResizeObserver() {
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', () => this.resizeToHost());
      return;
    }
    this.resizeObserver = new ResizeObserver(() => this.resizeToHost());
    if (this.miniSlot) this.resizeObserver.observe(this.miniSlot);
    if (this.fullSlot) this.resizeObserver.observe(this.fullSlot);
  }

  resizeToHost() {
    if (!this.webglAvailable || !this.renderer || !this.camera || !this.canvasHost) return;
    const rect = this.canvasHost.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const width = Math.max(120, Math.floor(rect.width));
    const height = Math.max(120, Math.floor(rect.height));
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  setCameraPreset(presetName) {
    if (!this.webglAvailable || !this.camera || !this.controls) return;
    if (presetName === 'reset') {
      // Reset visual únicamente; NO envía comandos físicos ni resetea el vehículo real (Req. 7.5)
      presetName = 'iso';
    }
    const preset = CAMERA_PRESETS[presetName] || CAMERA_PRESETS.iso;
    this.camera.position.set(...preset.pos);
    this.controls.target.set(...preset.target);
    this.controls.update();
  }

  setConnectivityStatus({ wsConnected, apiAvailable } = {}) {
    if (typeof apiAvailable === 'boolean') {
      this.operationalState.apiAvailable = apiAvailable;
    }
    if (typeof wsConnected === 'boolean') {
      const wasConnected = this.operationalState.wsConnected;
      this.operationalState.wsConnected = wsConnected;

      if (!wsConnected) {
        // Req 10.5: Ante pérdida de conexión desarmar REAL, detener animación y exigir rearmado manual
        this.operationalState.realArmed = false;
        this.motion.haltImmediate(this.operationalState.mode === TWIN_MODES.STOP ? 'STOP' : 'DEMO');
        if (this.operationalState.mode === TWIN_MODES.REAL) {
          this.operationalState.mode = TWIN_MODES.DEMO;
        }
        this.operationalState.safetyMessage = 'WSS desconectado · REAL desarmado por seguridad';
        if (wasConnected) {
          this.onStatusLog?.('Pérdida de WSS: modo REAL desarmado y cinemática detenida.', 'warn');
        }
      } else if (!wasConnected) {
        this.sync.markReconnectReset();
        this.operationalState.safetyMessage = 'WSS en línea · Pose estimada sincronizada';
      }
    }
    this.#emitTelemetry(true);
  }

  /**
   * Habilita o desarma explícitamente el modo REAL (Req. 9.1 y 9.2).
   * @param {boolean} arm
   * @returns {{ ok: boolean, reason?: string }}
   */
  setRealModeArmed(arm) {
    if (!arm) {
      this.operationalState.realArmed = false;
      this.operationalState.mode = TWIN_MODES.DEMO;
      this.motion.haltImmediate('DEMO');
      this.operationalState.safetyMessage = 'Modo DEMO local activo · Sin tráfico físico';
      this.onStatusLog?.('Modo REAL desarmado · Retorno a DEMO local.', 'info');
      this.#emitTelemetry(true);
      return { ok: true };
    }

    if (!this.operationalState.wsConnected || !this.operationalState.apiAvailable) {
      this.operationalState.realArmed = false;
      this.operationalState.safetyMessage = 'Bloqueado: API y WSS deben estar en línea para armar REAL';
      this.onStatusLog?.('Intento de armado REAL rechazado: API o WSS no disponibles.', 'danger');
      this.#emitTelemetry(true);
      return { ok: false, reason: 'API AWS y WebSocket WSS deben estar en línea para habilitar modo REAL.' };
    }

    this.operationalState.realArmed = true;
    this.operationalState.mode = TWIN_MODES.REAL;
    this.operationalState.safetyLocked = false;
    this.motion.haltImmediate('REAL');
    this.operationalState.safetyMessage = 'MODO REAL ARMADO · Sincronización estricta por eventos WSS';
    this.onStatusLog?.('MODO REAL armado explícitamente por operador.', 'info');
    this.#emitTelemetry(true);
    return { ok: true };
  }

  isRealModeArmed() {
    return Boolean(this.operationalState.realArmed);
  }

  /**
   * Ejecuta un comando únicamente en el simulador local (MODO DEMO predeterminado, sin tráfico físico).
   */
  applyLocalDemoCommand(code, label = null, { continuous = false } = {}) {
    if (this.operationalState.realArmed) return;
    this.operationalState.mode = TWIN_MODES.DEMO;
    this.operationalState.safetyLocked = false;
    this.operationalState.lastCommandCode = code;
    this.operationalState.lastCommandName = label ? `${label} [DEMO Local]` : `Cód. ${code} [DEMO Local]`;
    this.operationalState.lastOrigin = 'Simulador DEMO';
    this.operationalState.safetyMessage = 'Modo DEMO local · Sin peticiones físicas';
    this.sync.commandStage = 'SIMULACIÓN LOCAL (DEMO)';
    this.motion.applyCommand(code, {
      mode: 'DEMO',
      durationMs: 1400,
      continuous: Boolean(continuous)
    });
    this.#emitTelemetry(true);
  }

  /**
   * Procesa eventos reales desde WSS (`vehiculo_iot_api`).
   * En modo REAL, el gemelo solo anima ante eventos WSS válidos (Req. 8.2, 8.3).
   */
  handleWebSocketEvent(wsEvent) {
    const evalRes = this.sync.evaluateIncomingEvent(wsEvent);
    if (!evalRes.accepted) return;

    const tipo = wsEvent.tipo;

    if (tipo === 'detener') {
      this.triggerEmergencyStop(wsEvent.origen || 'WSS · DETENER');
      return;
    }

    if (tipo === 'estado_inicial') {
      const first = Array.isArray(wsEvent.estado) && wsEvent.estado[0] ? wsEvent.estado[0] : null;
      if (first) {
        this.operationalState.lastCommandName = first.comando || 'Estado inicial';
        this.operationalState.lastCommandCode = Number(first.codigo ?? 0);
        this.operationalState.lastOrigin = 'Handshake WSS';
      }
      this.#emitTelemetry(true);
      return;
    }

    if (tipo === 'movimiento_individual') {
      const codigo = Number(wsEvent.codigo ?? wsEvent.id_comando);
      this.operationalState.mode = TWIN_MODES.REAL;
      this.operationalState.safetyLocked = false;
      this.operationalState.lastCommandName = wsEvent.comando || `Comando #${codigo}`;
      this.operationalState.lastCommandCode = Number.isFinite(codigo) ? codigo : null;
      this.operationalState.lastOrigin = wsEvent.origen || 'WSS';
      this.operationalState.safetyMessage = 'Movimiento reportado por WSS (Pose estimada)';
      const isContinuousMove = wsEvent.mantener_activo === true || (Number.isFinite(codigo) && codigo >= 1 && codigo <= 8 && !wsEvent.duracion_ms);
      this.motion.applyCommand(Number.isFinite(codigo) ? codigo : null, {
        mode: 'REAL',
        durationMs: Number(wsEvent.duracion_ms) || undefined,
        continuous: isContinuousMove
      });
      this.onStatusLog?.(`[WSS REAL] ${this.operationalState.lastCommandName} (#${codigo})`, 'info');
      this.#emitTelemetry(true);
      return;
    }

    if (tipo === 'demo_inicio' || tipo === 'demo_paso' || tipo === 'demo_fin' || tipo === 'demo_cancelada') {
      const codigo = tipo === 'demo_paso' ? Number(wsEvent.codigo ?? wsEvent.id_comando) : null;
      this.operationalState.mode = tipo === 'demo_fin' || tipo === 'demo_cancelada'
        ? (this.operationalState.realArmed ? TWIN_MODES.REAL : TWIN_MODES.DEMO)
        : TWIN_MODES.DEMO;
      this.operationalState.lastCommandName = tipo === 'demo_paso'
        ? `${wsEvent.comando || 'Paso'} [DEMO AWS]`
        : tipo === 'demo_inicio'
          ? 'Iniciando DEMO AWS'
          : 'DEMO AWS finalizada';
      this.operationalState.lastCommandCode = Number.isFinite(codigo) ? codigo : 0;
      this.operationalState.lastOrigin = 'SERVIDOR · DEMO';
      this.motion.applyCommand(codigo, {
        mode: this.operationalState.mode,
        durationMs: Number(wsEvent.duracion_ms) || 1800
      });
      this.#emitTelemetry(true);
    }
  }

  triggerEmergencyStop(source = 'BOTÓN DETENER') {
    this.operationalState.mode = TWIN_MODES.STOP;
    this.operationalState.safetyLocked = true;
    this.operationalState.lastCommandName = 'DETENER (Paro de Emergencia)';
    this.operationalState.lastCommandCode = 0;
    this.operationalState.lastOrigin = source;
    this.operationalState.safetyMessage = 'PARO DE EMERGENCIA ACTIVO · Cinemática detenida';
    this.motion.haltImmediate('STOP');
    this.onStatusLog?.(`[SEGURIDAD] Paro de emergencia (${source})`, 'danger');
    this.#emitTelemetry(true);
  }

  #startLoop() {
    const animate = (now) => {
      this.rafId = window.requestAnimationFrame(animate);
      const dt = (now - this.lastFrameTime) / 1000;
      this.lastFrameTime = now;
      this.elapsedTime += Math.min(dt, 0.05);

      this.fpsFrames += 1;
      if (now - this.fpsLastCheck >= 1000) {
        this.currentFps = Math.round((this.fpsFrames * 1000) / (now - this.fpsLastCheck));
        this.fpsFrames = 0;
        this.fpsLastCheck = now;
      }

      this.motion.step(dt);
      this.#syncModelToMotion();

      if (this.controls) this.controls.update();
      if (this.renderer && this.scene && this.camera) {
        this.renderer.render(this.scene, this.camera);
      }

      if (now - this.lastTelemetryEmit >= 120) {
        this.lastTelemetryEmit = now;
        this.#emitTelemetry(false);
      }
    };

    this.rafId = window.requestAnimationFrame(animate);
  }

  #syncModelToMotion() {
    if (!this.model) return;
    const s = this.motion.state;
    const { nodes, materials, trackCleats, hydraulics, lights, soundRing } = this.model;

    nodes.chassis.position.set(s.posX, 0, s.posZ);
    nodes.chassis.rotation.y = s.chassisYaw;
    nodes.turret_pivot.rotation.y = s.turretYaw;
    nodes.boom_pivot.rotation.x = s.boomAngle;
    nodes.stick_pivot.rotation.x = s.stickAngle;
    nodes.bucket_pivot.rotation.x = s.bucketAngle;

    // Zapatas de orugas
    const halfLen = 0.67;
    const radius = 0.16;
    const placeCleats = (list, phase) => {
      list.forEach(({ mesh, offset }) => {
        const t = ((offset + phase) % 1 + 1) % 1;
        if (t < 0.4) {
          const u = t / 0.4;
          mesh.position.set(0, 0.35, -halfLen + u * (halfLen * 2));
          mesh.rotation.x = 0;
        } else if (t < 0.5) {
          const ang = ((t - 0.4) / 0.1) * Math.PI;
          mesh.position.set(0, 0.18 + Math.cos(ang) * radius, halfLen + Math.sin(ang) * radius);
          mesh.rotation.x = ang;
        } else if (t < 0.9) {
          const u = (t - 0.5) / 0.4;
          mesh.position.set(0, 0.015, halfLen - u * (halfLen * 2));
          mesh.rotation.x = Math.PI;
        } else {
          const ang = ((t - 0.9) / 0.1) * Math.PI;
          mesh.position.set(0, 0.18 - Math.cos(ang) * radius, -halfLen - Math.sin(ang) * radius);
          mesh.rotation.x = Math.PI + ang;
        }
      });
    };
    placeCleats(trackCleats.left, s.leftTrackPhase);
    placeCleats(trackCleats.right, s.rightTrackPhase);

    // Cilindros hidráulicos entre anclajes reales
    this.model.root.updateMatrixWorld(true);
    const invRoot = new THREE.Matrix4().copy(this.model.root.matrixWorld).invert();
    const posA = new THREE.Vector3();
    const posB = new THREE.Vector3();
    for (const { cyl, anchorA, anchorB } of hydraulics) {
      anchorA.getWorldPosition(posA).applyMatrix4(invRoot);
      anchorB.getWorldPosition(posB).applyMatrix4(invRoot);
      cyl.barrelRoot.position.copy(posA);
      cyl.barrelRoot.lookAt(posB);
      cyl.rodRoot.position.copy(posB);
      cyl.rodRoot.lookAt(posA);
    }

    // Luces LED
    lights.cabSpotLight.intensity = s.lightsOn ? 4.5 : 0;
    materials.headlightLens.emissive.setHex(s.lightsOn ? 0xfef08a : 0x000000);
    materials.headlightLens.emissiveIntensity = s.lightsOn ? 1.5 : 0;

    // Pulso acústico
    if (s.hornPulse > 0) {
      const sc = 1 + (1 - s.hornPulse) * 2.2;
      soundRing.mesh.scale.set(sc, sc, sc);
      soundRing.material.opacity = s.hornPulse * 0.85;
    } else {
      soundRing.material.opacity = 0;
    }

    // Baliza de techo según modo
    if (this.operationalState.mode === TWIN_MODES.STOP) {
      const pulse = 0.5 + 0.5 * Math.sin(this.elapsedTime * 12);
      materials.beacon.color.setHex(0xef4444);
      materials.beacon.emissive.setHex(0xef4444);
      materials.beacon.emissiveIntensity = 0.6 + pulse * 1.4;
      lights.beaconLight.color.setHex(0xef4444);
      lights.beaconLight.intensity = 1.0 + pulse * 1.2;
    } else if (this.operationalState.mode === TWIN_MODES.DEMO) {
      const pulse = 0.5 + 0.5 * Math.sin(this.elapsedTime * 6);
      materials.beacon.color.setHex(0xfbbf24);
      materials.beacon.emissive.setHex(0xf59e0b);
      materials.beacon.emissiveIntensity = 0.45 + pulse * 0.9;
      lights.beaconLight.color.setHex(0xfbbf24);
      lights.beaconLight.intensity = 0.5 + pulse * 0.7;
    } else {
      materials.beacon.color.setHex(0xa855f7);
      materials.beacon.emissive.setHex(0xa855f7);
      materials.beacon.emissiveIntensity = s.activeCode ? 0.95 : 0.3;
      lights.beaconLight.color.setHex(0xa855f7);
      lights.beaconLight.intensity = s.activeCode ? 0.8 : 0.25;
    }
  }

  #emitTelemetry(force = false) {
    if (!this.onTelemetryUpdate) return;
    if (!force && !this.model) return;
    const kin = this.motion.getSnapshot();
    const syncInfo = this.sync.getSyncSnapshot();

    this.onTelemetryUpdate({
      ...this.operationalState,
      ...kin,
      ...syncInfo,
      fps: this.currentFps,
      physicalSpecs: PHYSICAL_SPECS,
      webglAvailable: this.webglAvailable
    });
  }
}
