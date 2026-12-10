/**
 * @file main.js
 * @description Orquestador principal de la Plataforma Integral IoT (Excavadora CAT-320):
 *   - Ventana 1 (4.1 CONTROL): Doble Joystick RC, botones táctiles, DETENER y ejecución DEMO.
 *   - Ventana 2 (4.2 MONITOREO): Tarjeta destacada del último movimiento en vivo y tabla de los 10
 *     movimientos individuales persistidos en Amazon RDS, sincronizados por WSS + REST sin recargar.
 *   - Ventana 3 (4.3 ADMINISTRACIÓN): Plataforma comercial multiusuario (Roles Administrador,
 *     Usuario Comprador e Invitado), Inventario de Modelos y Unidades, Clientes, Editor Visual
 *     de DEMOs en RDS, Sesión Temporal de Exhibición (60s) y Bitácora de Auditoría.
 */

import { APP_CONFIG } from './config/api.config.js';
import { iotApiService } from './services/iot.api.service.js';
import { VehicleWsClient, WS_CONNECTION_STATES } from './services/ws.client.js';
import { ConnectivityMonitor } from './controllers/connectivity.monitor.js';
import { CommandDispatcher } from './controllers/command.dispatcher.js';
import { JoystickController, RIGHT_ARM_DIRECTION_MAP } from './controllers/joystick.controller.js';
import { DemoController } from './controllers/demo.controller.js';
import { MonitoringController } from './controllers/monitoring.controller.js';
import { AdminController } from './controllers/admin.controller.js';
import { UiRenderer } from './ui/ui.renderer.js';
import { DigitalTwinController } from './twin/digital.twin.controller.js';
import { InputArbitrator, INPUT_SOURCES } from './controllers/input.arbitrator.js?v=20261209-17';
import { UnifiedVoiceModality } from './modalities/voice.alexa.modality.js?v=20261209-16';
import { GesturesModality } from './modalities/gestures.modality.js?v=20261209-16';

const AUTH_SESSION_STORAGE_KEY = 'control_iot_auth_session_v1';

class ExcavatorControlApp {
  constructor() {
    this.ui = new UiRenderer();
    this.activeView = 'control';
    this.wasWsDisconnected = false;
    this.localDemoRunToken = 0;
    this.localDemoTimer = null;

    // 1. Monitor de Conectividad de 3 Indicadores (WSS, AWS API, Amazon RDS)
    this.connectivityMonitor = new ConnectivityMonitor({
      apiService: iotApiService,
      onUpdate: (snapshot) => {
        this.ui.renderConnectivity(snapshot);
        if (this.digitalTwin) {
          this.digitalTwin.setConnectivityStatus({
            apiAvailable: snapshot?.api?.status === 'AVAILABLE'
          });
        }
      }
    });

    // 2. Controlador de Monitoreo en Tiempo Real (Práctica 4.2)
    this.monitoringController = new MonitoringController({
      apiService: iotApiService,
      onStateChange: (monSnapshot) => this.ui.renderMonitoringView(monSnapshot),
      onRdsEvidence: (rawPayload) => this.connectivityMonitor.recordRdsEvidenceFromPayload(rawPayload)
    });

    // 3. Controlador de secuencias DEMO
    this.demoController = new DemoController({
      apiService: iotApiService,
      onStateChange: (demoState) => {
        this.ui.renderDemoPanel(demoState);
        const locked = Boolean(demoState.activeDemo);
        if (this.joystickController) {
          this.joystickController.setDisabled(locked);
        }
        if (this.rightJoystickController) {
          this.rightJoystickController.setDisabled(locked);
        }
      },
      onFeedback: (feedback) => this.ui.renderOperationFeedback(feedback),
      onRdsEvidence: (rawPayload) => this.connectivityMonitor.recordRdsEvidenceFromPayload(rawPayload)
    });

    // 4. Controlador de Administración Comercial Multiusuario (Práctica 4.3)
    this.adminController = new AdminController({
      apiService: iotApiService,
      onStateChange: (adminSnapshot) => this.ui.renderAdminView(adminSnapshot),
      onFeedback: (feedback) => this.ui.renderOperationFeedback(feedback),
      onRdsEvidence: (rawPayload) => this.connectivityMonitor.recordRdsEvidenceFromPayload(rawPayload),
      onDemosChanged: async () => {
        await this.demoController.loadCatalogAndActiveState();
      },
      onEmergencyStop: async () => {
        await this.commandDispatcher.executeStop({ source: 'STOP_BUTTON' });
      }
    });

    // 5. Despachador único de comandos (2 Joysticks + Botones + Prioridad DETENER + RBAC 4.3)
    this.commandDispatcher = new CommandDispatcher({
      apiService: iotApiService,
      onControlStateChange: (stateEvt) => this.ui.updateControlVisualState(stateEvt),
      onOperationFeedback: (feedback) => {
        this.ui.renderOperationFeedback(feedback);
        if (feedback.command) {
          this.ui.renderLastKnownStatus({
            comando: feedback.command.nombre,
            codigo: feedback.command.codigo,
            timestamp: feedback.timestamp
          });
        }
      },
      onRdsEvidence: (rawPayload) => this.connectivityMonitor.recordRdsEvidenceFromPayload(rawPayload),
      isDemoRunning: () => this.demoController.isRunning(),
      onEmergencyCancelDemo: () => this.demoController.cancelActiveDemo(),
      authorizeCommand: (vehicleId, code) => this.adminController.authorizeVehicleOperation(vehicleId, code)
    });

    const joystickDispatcherAdapter = {
      handleJoystickTransition: async (targetCode, reason, joystickId) => {
        if (!this.digitalTwin.isRealModeArmed()) {
          if (targetCode === null) {
            this.digitalTwin.triggerEmergencyStop('JOYSTICK_RELEASE (DEMO)');
          } else {
            this.digitalTwin.applyLocalDemoCommand(targetCode, `Joystick ${joystickId}`);
          }
          return;
        }
        return this.commandDispatcher.handleJoystickTransition(targetCode, reason, joystickId);
      }
    };

    // 6A. Joystick Izquierdo: Tracción / Orugas (Códigos 9, 11, 2, 4)
    this.joystickController = new JoystickController({
      baseElement: document.getElementById('joystick-base'),
      stickElement: document.getElementById('joystick-stick'),
      directionLabelElement: document.getElementById('joystick-direction-label'),
      dispatcher: joystickDispatcherAdapter,
      joystickId: 'LEFT'
    });

    // 6B. Joystick Derecho: Brazo y Torre (Códigos 1, 3, 10, 12)
    this.rightJoystickController = new JoystickController({
      baseElement: document.getElementById('joystick-right-base'),
      stickElement: document.getElementById('joystick-right-stick'),
      directionLabelElement: document.getElementById('joystick-right-direction-label'),
      dispatcher: joystickDispatcherAdapter,
      directionMap: RIGHT_ARM_DIRECTION_MAP,
      joystickId: 'RIGHT'
    });

    // 7. Gemelo Digital 3D (Práctica 5.4)
    this.digitalTwin = new DigitalTwinController({
      vehicleId: APP_CONFIG.VEHICLE_ID,
      onTelemetryUpdate: (snapshot) => this.ui.renderDigitalTwinTelemetry(snapshot),
      onStatusLog: (msg, level) => this.ui.appendTwinEventLog(msg, level)
    });

    // 7B. Modalidad Voz tipo Alexa + Árbitro de las 4 Modalidades de Entrada
    this.voiceModality = new UnifiedVoiceModality({
      onCommand: (code, label, meta) => this.dispatchControlAction(code, INPUT_SOURCES.VOICE, label, meta),
      onStop: (reason) => {
        this.stopLocalDemoPreview(reason);
        this.digitalTwin.triggerEmergencyStop(reason);
        if (this.digitalTwin.isRealModeArmed()) {
          if (this.demoController.isRunning()) {
            this.demoController.cancelActiveDemo();
          }
          this.commandDispatcher.executeStop({ source: 'VOICE', reason });
        } else {
          this.monitoringController.recordLocalCommand({ code: 0, source: 'Voz', label: 'Detener' });
        }
      },
      onUiUpdate: (u) => this.renderVoiceUi(u)
    });

    // 7C. Modalidad Gestos (Visión por Computadora MediaPipe)
    this.gesturesModality = new GesturesModality({
      videoEl: document.getElementById('gesture-video'),
      canvasEl: document.getElementById('gesture-canvas'),
      onCommand: (code, label, meta) => this.dispatchControlAction(code, INPUT_SOURCES.GESTURES, label, meta),
      onStop: (reason) => {
        this.digitalTwin.triggerEmergencyStop(reason);
        if (this.digitalTwin.isRealModeArmed()) {
          this.commandDispatcher.executeStop({ source: 'GESTURES', reason });
        } else {
          this.monitoringController.recordLocalCommand({ code: 0, source: 'Gestos', label: 'Detener' });
        }
      },
      onUiUpdate: (u) => this.renderGesturesUi(u)
    });

    this.inputArbitrator = new InputArbitrator({
      onCommand: (code, source, label) => this.dispatchControlAction(code, source, label),
      onStop: (reason) => {
        this.digitalTwin.triggerEmergencyStop(reason);
        if (this.digitalTwin.isRealModeArmed()) {
          this.commandDispatcher.executeStop({ source: 'STOP_BUTTON', reason });
        }
      },
      onSourceSwitch: (nextSource) => this.handleControlModalitySwitch(nextSource),
      onGyroTelemetry: (telemetry) => this.renderSensorTelemetry(telemetry),
      onStatusChange: (status) => this.ui.renderInputArbitratorStatus(status)
    });

    // 8. Cliente WebSocket único y compartido por CONTROL, GEMELO 3D, MONITOREO y ADMINISTRACIÓN
    this.wsClient = new VehicleWsClient({
      vehicleId: APP_CONFIG.VEHICLE_ID,
      onStateChange: (wsState, meta) => {
        this.connectivityMonitor.updateWsState(wsState, meta);
        this.digitalTwin.setConnectivityStatus({
          wsConnected: wsState === WS_CONNECTION_STATES.ONLINE
        });
        if (wsState === WS_CONNECTION_STATES.DISCONNECTED) {
          this.wasWsDisconnected = true;
        } else if (wsState === WS_CONNECTION_STATES.ONLINE && this.wasWsDisconnected) {
          this.wasWsDisconnected = false;
          // Al reconectar WSS, resincronizar estado e historial desde REST (Regla 7.4 de 4.2)
          this.monitoringController.loadInitialMonitoring({ silent: true });
        }
      },
      onEvent: (wsEvent) => this.handleIncomingWebSocketEvent(wsEvent)
    });
  }

  async init() {
    this.preventMobilePullToRefresh();
    this.bindUiEvents();
    this.joystickController.init();
    this.rightJoystickController.init();
    this.digitalTwin.init({
      miniSlotId: 'twin-mini-slot',
      fullSlotId: 'twin-full-slot'
    });

    this.connectivityMonitor.startMonitoring();
    this.wsClient.connect();

    await this.loadInitialData();
  }

  /**
   * Impide el pull-to-refresh (recarga por arrastre hacia abajo) en teléfonos móviles
   * en TODAS las ventanas de la aplicación (Control, Monitoreo y Administración).
   */
  preventMobilePullToRefresh() {
    let touchStartY = 0;

    document.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches && e.touches.length === 1) {
          touchStartY = e.touches[0].clientY;
        }
      },
      { passive: true }
    );

    document.addEventListener(
      'touchmove',
      (e) => {
        // Si está arrastrando dentro de la zona de joysticks, bloquear scroll siempre
        if (e.target.closest('.joystick-arena') || e.target.closest('.joystick-base')) {
          if (e.cancelable) e.preventDefault();
          return;
        }

        // Permitir scroll interno únicamente dentro de tablas o listas con contenido desplazable
        const scrollable = e.target.closest('.table-responsive, .demo-steps-container, .ws-events-feed, .audit-scroll-box');
        if (scrollable && scrollable.scrollHeight > scrollable.clientHeight) {
          const currentY = e.touches && e.touches[0] ? e.touches[0].clientY : touchStartY;
          const pullingDownAtTop = scrollable.scrollTop <= 0 && currentY > touchStartY;
          if (pullingDownAtTop && e.cancelable) {
            e.preventDefault();
          }
          return;
        }

        // En cualquier parte de Control, Monitoreo o Administración, si está en el tope superior y arrastra hacia abajo, bloquear pull-to-refresh
        const currentY = e.touches && e.touches[0] ? e.touches[0].clientY : touchStartY;
        const deltaY = currentY - touchStartY;
        if (window.scrollY <= 0 && deltaY > 0 && e.cancelable) {
          e.preventDefault();
        }
      },
      { passive: false }
    );
  }

  async loadInitialData() {
    try {
      const [vehicleRes, commandsRes, statusRes] = await Promise.all([
        iotApiService.getVehicleInfo(APP_CONFIG.VEHICLE_ID),
        iotApiService.getVehicleCommands(APP_CONFIG.VEHICLE_ID),
        iotApiService.getVehicleStatus(APP_CONFIG.VEHICLE_ID)
      ]);

      this.connectivityMonitor.recordRdsEvidenceFromPayload(vehicleRes.raw);
      this.connectivityMonitor.recordRdsEvidenceFromPayload(commandsRes.raw);
      this.connectivityMonitor.recordRdsEvidenceFromPayload(statusRes.raw);

      this.ui.renderVehicleMetadata(vehicleRes.vehicle);
      this.monitoringController.setVehicleContext(vehicleRes.vehicle);
      this.commandDispatcher.setCatalog(commandsRes.commands);
      this.ui.syncButtonsWithCatalog(commandsRes.commands);

      if (statusRes.status) {
        this.ui.renderLastKnownStatus(statusRes.status);
      }

      await Promise.all([
        this.demoController.loadCatalogAndActiveState(),
        this.monitoringController.loadInitialMonitoring({ silent: true }),
        this.adminController.loadAdminData()
      ]);

      try {
        const rawSaved = sessionStorage.getItem(AUTH_SESSION_STORAGE_KEY);
        if (rawSaved) {
          const parsed = JSON.parse(rawSaved);
          if (parsed?.usuario && parsed?.token_sesion) {
            this.adminController.applyAuthenticatedSession(parsed);
          }
        }
      } catch {
        // Ignorar sesión corrupta y mantener modo Invitado
      }
      this.adminController.emitState();

      this.ui.renderOperationFeedback({
        type: 'success',
        stage: 'IDLE',
        title: 'Cabina lista (Modo Local)',
        message: `Control, Monitoreo (10 registros) y Administración sincronizados con AWS.`
      });
    } catch (error) {
      this.connectivityMonitor.recordRdsFailure(error);
      this.ui.renderOperationFeedback({
        type: 'danger',
        stage: 'ERROR',
        title: 'Sincronización inicial incompleta',
        message: error?.message || 'No se pudieron recuperar todos los catálogos.'
      });
    }
  }

  bindUiEvents() {
    // 1. Navegación entre las 3 ventanas: CONTROL (4.1) | MONITOREO (4.2) | ADMINISTRACIÓN (4.3)
    document.querySelectorAll('[data-nav-view]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', (event) => {
        event.preventDefault();
        const targetView = tabBtn.getAttribute('data-nav-view');
        if (!targetView) return;
        const snapshot = this.adminController.getSnapshot();
        if (!snapshot.allowedNavViews.includes(targetView)) {
          this.ui.renderOperationFeedback({
            type: 'warning',
            stage: 'RBAC',
            title: 'Acceso restringido',
            message: 'Inicia sesión con tus credenciales para acceder a esta ventana.'
          });
          return;
        }
        this.activeView = targetView;
        this.ui.switchActiveView(targetView);

        if (targetView === 'gemelo') {
          this.digitalTwin.mountToSlot('full');
        } else if (targetView === 'control') {
          this.digitalTwin.mountToSlot('mini');
        } else if (targetView === 'monitoreo') {
          this.monitoringController.loadInitialMonitoring({ silent: true });
        } else if (targetView === 'administracion') {
          this.adminController.loadAdminData();
        }
      });
    });

    // 1B. Controles del Gemelo Digital 3D (Expandir, Cámaras, Paro de Emergencia)
    const btnExpandTwin = document.getElementById('btn-expand-twin');
    if (btnExpandTwin) {
      btnExpandTwin.addEventListener('click', (event) => {
        event.preventDefault();
        this.activeView = 'gemelo';
        this.ui.switchActiveView('gemelo');
        this.digitalTwin.mountToSlot('full');
      });
    }

    document.querySelectorAll('[data-twin-cam]').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        const preset = btn.getAttribute('data-twin-cam');
        if (preset) this.digitalTwin.setCameraPreset(preset);
      });
    });

    const btnTwinStop = document.getElementById('btn-twin-emergency-stop');
    if (btnTwinStop) {
      btnTwinStop.addEventListener('click', (event) => {
        event.preventDefault();
        this.joystickController?.resetToNeutral('STOP_BUTTON');
        this.rightJoystickController?.resetToNeutral('STOP_BUTTON');
        this.digitalTwin.triggerEmergencyStop('BOTÓN DETENER (GEMELO)');
        if (this.digitalTwin.isRealModeArmed()) {
          this.commandDispatcher.executeStop({ source: 'STOP_BUTTON' });
        }
      });
    }

    // 1C. Selector segmentado Local vs Red AWS (Modo REAL) + Modalidades
    const setMode = (armReal) => {
      const result = this.digitalTwin.setRealModeArmed(armReal);
      if (!result.ok) {
        this.ui.renderOperationFeedback({
          type: 'danger',
          stage: 'ERROR',
          title: 'Red AWS bloqueada por seguridad',
          message: result.reason
        });
      }
    };
    document.getElementById('btn-mode-local')?.addEventListener('click', (e) => {
      e.preventDefault();
      setMode(false);
    });
    document.getElementById('btn-mode-aws')?.addEventListener('click', (e) => {
      e.preventDefault();
      setMode(true);
    });

    document.querySelectorAll('[data-input-source]').forEach((btn) => {
      btn.addEventListener('click', async (event) => {
        event.preventDefault();
        const src = btn.getAttribute('data-input-source');
        if (src) await this.inputArbitrator.switchSource(src);
      });
    });

    // Botón "Mantener para Habilitar Control" en Sensores (dead-man switch)
    const holdBtn = document.getElementById('btn-sensor-hold');
    if (holdBtn) {
      const startHold = (e) => {
        e.preventDefault();
        holdBtn.classList.replace('btn-purple-primary', 'btn-success');
        this.inputArbitrator.setSensorHoldActive(true);
      };
      const endHold = () => {
        holdBtn.classList.replace('btn-success', 'btn-purple-primary');
        this.inputArbitrator.setSensorHoldActive(false);
      };
      holdBtn.addEventListener('pointerdown', startHold);
      holdBtn.addEventListener('pointerup', endHold);
      holdBtn.addEventListener('pointercancel', endHold);
      holdBtn.addEventListener('pointerleave', endHold);
    }

    document.getElementById('btn-sensor-calibrate')?.addEventListener('click', async () => {
      await this.inputArbitrator.calibrateGyro();
    });

    document.getElementById('btn-sensor-run-demo')?.addEventListener('click', async () => {
      const demoId = Number(document.getElementById('sensor-demo-select')?.value || 0);
      const mainDemoSelect = document.getElementById('demo-select');
      if (mainDemoSelect && demoId) mainDemoSelect.value = String(demoId);
      if (this.digitalTwin.isDemoLocalMode()) {
        await this.startLocalDemoPreview();
      } else {
        await this.demoController.executeSelectedDemo(demoId || undefined);
      }
    });

    document.getElementById('btn-sensor-stop-demo')?.addEventListener('click', async () => {
      this.stopLocalDemoPreview();
      this.digitalTwin.triggerEmergencyStop('PARAR DEMO (SENSORES)');
      if (this.digitalTwin.isRealModeArmed()) {
        await this.demoController.cancelActiveDemo();
      }
    });

    document.getElementById('btn-voice-mic')?.addEventListener('click', async () => {
      await this.voiceModality.toggle();
    });

    document.getElementById('btn-voice-stop')?.addEventListener('click', () => {
      this.digitalTwin.triggerEmergencyStop('BOTÓN DETENER (VOZ)');
      if (this.digitalTwin.isRealModeArmed()) {
        this.commandDispatcher.executeStop({ source: 'VOICE', reason: 'BOTÓN DETENER (VOZ)' });
      }
      this.renderVoiceUi({ command: null, status: 'Detenido · Di "Excavadora"…' });
    });

    document.getElementById('btn-gesture-camera')?.addEventListener('click', async () => {
      await this.gesturesModality.toggle();
    });

    document.getElementById('btn-gesture-stop')?.addEventListener('click', () => {
      this.gesturesModality.calibrate();
      this.digitalTwin.triggerEmergencyStop('BOTÓN DETENER (GESTOS)');
      if (this.digitalTwin.isRealModeArmed()) {
        this.commandDispatcher.executeStop({ source: 'GESTURES', reason: 'BOTÓN DETENER (GESTOS)' });
      } else {
        this.monitoringController.recordLocalCommand({ code: 0, source: 'Gestos', label: 'Detener' });
      }
    });

    const btnConfirmVoice = document.getElementById('btn-confirm-voice');
    if (btnConfirmVoice) {
      btnConfirmVoice.addEventListener('click', (event) => {
        event.preventDefault();
        this.inputArbitrator.confirmPendingVoice();
      });
    }

    // 2. Botones de comando del catálogo en CONTROL (respeta DEMO local vs REAL armado)
    document.querySelectorAll('.manual-cmd-btn[data-command-code]').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        const code = Number(btn.getAttribute('data-command-code'));
        const label = btn.getAttribute('aria-label') || btn.textContent?.trim() || `Cód. ${code}`;
        this.dispatchControlAction(code, 'BUTTON', label);
      });
    });

    // 3. Botón prioritario DETENER
    const btnStop = document.getElementById('btn-emergency-stop');
    if (btnStop) {
      btnStop.addEventListener('click', (event) => {
        event.preventDefault();
        if (this.joystickController) {
          this.joystickController.resetToNeutral('STOP_BUTTON');
        }
        if (this.rightJoystickController) {
          this.rightJoystickController.resetToNeutral('STOP_BUTTON');
        }
        this.digitalTwin.triggerEmergencyStop('BOTÓN DETENER');
        this.commandDispatcher.executeStop({ source: 'STOP_BUTTON' });
      });
    }

    // 4. Controles del módulo DEMO en CONTROL
    const demoSelect = document.getElementById('demo-select');
    if (demoSelect) {
      demoSelect.addEventListener('change', (event) => {
        const selectedId = Number(event.target.value);
        this.demoController.selectDemo(selectedId);
      });
    }

    const btnStartDemo = document.getElementById('btn-start-demo');
    if (btnStartDemo) {
      btnStartDemo.addEventListener('click', (event) => {
        event.preventDefault();
        const auth = this.adminController.authorizeVehicleOperation(APP_CONFIG.VEHICLE_ID, 99);
        if (!auth.allowed) {
          this.ui.renderOperationFeedback({
            type: 'danger',
            stage: 'ERROR',
            title: 'Ejecución DEMO restringida',
            message: auth.reason
          });
          return;
        }
        if (!this.digitalTwin.isRealModeArmed()) {
          this.startLocalDemoPreview();
          return;
        }
        this.demoController.startSelectedDemo();
      });
    }

    const btnCancelDemo = document.getElementById('btn-cancel-demo');
    if (btnCancelDemo) {
      btnCancelDemo.addEventListener('click', (event) => {
        event.preventDefault();
        this.stopLocalDemoPreview('DEMO detenida por el operador');
        if (this.digitalTwin.isRealModeArmed() || this.demoController.isRunning()) {
          this.demoController.cancelActiveDemo();
        }
      });
    }

    // Botón "Demo" en la fila de FUNCIONES de la cabina central (muestra/oculta pasos o inicia DEMO)
    const btnToggleInlineDemo = document.getElementById('btn-toggle-inline-demo');
    const demoStepsList = document.getElementById('demo-steps-list');
    if (btnToggleInlineDemo && demoStepsList) {
      btnToggleInlineDemo.addEventListener('click', (event) => {
        event.preventDefault();
        demoStepsList.hidden = !demoStepsList.hidden;
      });
    }

    // Botones de Ejecutar / Cancelar en la pestaña "Secuencias"
    const btnSeqStartDemo = document.getElementById('btn-seq-start-demo');
    if (btnSeqStartDemo) {
      btnSeqStartDemo.addEventListener('click', (event) => {
        event.preventDefault();
        const auth = this.adminController.authorizeVehicleOperation(APP_CONFIG.VEHICLE_ID, null);
        if (!auth.allowed) {
          this.ui.renderOperationFeedback({
            type: 'danger',
            stage: 'ERROR',
            title: 'Ejecución DEMO restringida',
            message: auth.reason
          });
          return;
        }
        this.demoController.startSelectedDemo();
      });
    }

    const btnSeqCancelDemo = document.getElementById('btn-seq-cancel-demo');
    if (btnSeqCancelDemo) {
      btnSeqCancelDemo.addEventListener('click', (event) => {
        event.preventDefault();
        this.demoController.cancelActiveDemo();
      });
    }

    // 5. Botones de conectividad y resincronización en MONITOREO
    const btnReconnectWs = document.getElementById('btn-reconnect-ws');
    if (btnReconnectWs) {
      btnReconnectWs.addEventListener('click', () => {
        this.wsClient.reconnectNow();
      });
    }

    const btnCheckHealth = document.getElementById('btn-check-health');
    if (btnCheckHealth) {
      btnCheckHealth.addEventListener('click', async () => {
        await this.connectivityMonitor.checkAwsApiHealth();
        await this.connectivityMonitor.verifyRdsReadOnly();
      });
    }

    const btnRefreshMonitoring = document.getElementById('btn-refresh-monitoring');
    if (btnRefreshMonitoring) {
      btnRefreshMonitoring.addEventListener('click', () => {
        this.monitoringController.loadInitialMonitoring({ silent: false });
      });
    }

    const btnClearFeed = document.getElementById('btn-clear-ws-feed');
    if (btnClearFeed) {
      btnClearFeed.addEventListener('click', () => {
        const feed = document.getElementById('ws-events-feed');
        if (feed) {
          feed.replaceChildren();
          const empty = document.createElement('div');
          empty.className = 'ws-feed-empty text-secondary small';
          empty.textContent = 'Bitácora limpia. Esperando eventos WSS...';
          feed.appendChild(empty);
        }
      });
    }

    // 6. Eventos de la Vista 4.3 ADMINISTRACIÓN (Sub-pestañas sin deslizar + Roles)
    document.querySelectorAll('[data-admin-subview]').forEach((subBtn) => {
      subBtn.addEventListener('click', (e) => {
        e.preventDefault();
        const targetSub = subBtn.getAttribute('data-admin-subview');
        document.querySelectorAll('[data-admin-subview]').forEach((b) => {
          b.classList.toggle('active', b.getAttribute('data-admin-subview') === targetSub);
        });
        ['unidades', 'demos', 'exhibicion', 'auditoria'].forEach((subName) => {
          const el = document.getElementById(`admin-subview-${subName}`);
          if (el) {
            const isMatch = subName === targetSub;
            el.hidden = !isMatch;
            el.classList.toggle('active-subview', isMatch);
          }
        });
      });
    });

    // Autenticación estricta (Login / Logout)
    const loginModal = document.getElementById('auth-login-modal');
    const loginForm = document.getElementById('form-auth-login');
    const loginError = document.getElementById('auth-login-error');
    const openLoginModal = () => {
      if (!loginModal) return;
      if (loginError) {
        loginError.hidden = true;
        loginError.textContent = '';
      }
      loginModal.hidden = false;
      loginModal.classList.add('d-flex');
      document.getElementById('login-username-input')?.focus();
    };
    const closeLoginModal = () => {
      if (!loginModal) return;
      loginModal.classList.remove('d-flex');
      loginModal.hidden = true;
    };

    document.getElementById('btn-open-login')?.addEventListener('click', openLoginModal);
    document.getElementById('btn-close-login')?.addEventListener('click', closeLoginModal);
    document.getElementById('btn-cancel-login')?.addEventListener('click', closeLoginModal);

    document.getElementById('btn-toggle-login-password')?.addEventListener('click', (e) => {
      const pwdInput = document.getElementById('login-password-input');
      const icon = e.currentTarget?.querySelector('i');
      if (!pwdInput) return;
      const show = pwdInput.type === 'password';
      pwdInput.type = show ? 'text' : 'password';
      if (icon) {
        icon.className = show ? 'bi bi-eye-slash' : 'bi bi-eye';
      }
    });

    if (loginForm) {
      loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (loginError) {
          loginError.hidden = true;
          loginError.textContent = '';
        }
        const username = document.getElementById('login-username-input')?.value || '';
        const password = document.getElementById('login-password-input')?.value || '';
        const submitBtn = document.getElementById('btn-submit-login');
        if (submitBtn) submitBtn.disabled = true;

        try {
          let res;
          try {
            res = await iotApiService.loginUser({ rol: 'USUARIO', username, password });
          } catch (firstErr) {
            // Si la cuenta pertenece a ADMIN (403 por rol), autenticar automáticamente como ADMIN
            if (firstErr?.status === 403 || String(firstErr?.message || '').includes('ADMIN')) {
              res = await iotApiService.loginUser({ rol: 'ADMIN', username, password });
            } else {
              throw firstErr;
            }
          }
          if (res?.ok && res?.usuario) {
            try {
              sessionStorage.setItem(
                AUTH_SESSION_STORAGE_KEY,
                JSON.stringify({ usuario: res.usuario, token_sesion: res.token_sesion })
              );
            } catch {
              // Ignorar si sessionStorage no está disponible
            }
            this.adminController.applyAuthenticatedSession(res);
            loginForm.reset();
            closeLoginModal();
          } else if (loginError) {
            loginError.textContent = res?.mensaje || 'Credenciales inválidas.';
            loginError.hidden = false;
          }
        } catch (err) {
          if (loginError) {
            loginError.textContent = err?.message || 'Error de autenticación. Verifica usuario, contraseña y perfil.';
            loginError.hidden = false;
          }
        } finally {
          if (submitBtn) submitBtn.disabled = false;
        }
      });
    }

    document.getElementById('btn-logout-session')?.addEventListener('click', async () => {
      this.stopLocalDemoPreview();
      if (this.digitalTwin.isRealModeArmed()) {
        await this.commandDispatcher.executeStop({ source: 'LOGOUT', reason: 'Cierre de sesión' });
      }
      try {
        sessionStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
      } catch {
        // Ignorar
      }
      await this.adminController.logoutSession();
      document.querySelector('[data-nav-view="control"]')?.click();
    });

    const supportSwitch = document.getElementById('admin-support-consent-switch');
    if (supportSwitch) {
      supportSwitch.addEventListener('change', (e) => {
        this.adminController.setAdminSupportConsent(e.target.checked);
      });
    }

    // Formulario Alta de Unidad Física en RDS
    const formNewUnit = document.getElementById('form-admin-new-unit');
    if (formNewUnit) {
      formNewUnit.addEventListener('submit', async (e) => {
        e.preventDefault();
        const nombre = document.getElementById('new-unit-name')?.value;
        const modelo = document.getElementById('new-unit-model')?.value;
        const microcontrolador = document.getElementById('new-unit-mcu')?.value;
        const descripcion = document.getElementById('new-unit-desc')?.value;
        const id_cliente = document.getElementById('new-unit-client')?.value;
        const estado_comercial = document.getElementById('new-unit-status')?.value;

        const ok = await this.adminController.registerNewUnit({
          nombre,
          modelo,
          descripcion,
          microcontrolador,
          id_cliente,
          estado_comercial
        });
        if (ok) formNewUnit.reset();
      });
    }

    // Formulario Alta de Usuario o Administrador en RDS
    const formNewUser = document.getElementById('form-admin-new-user');
    if (formNewUser) {
      formNewUser.addEventListener('submit', async (e) => {
        e.preventDefault();
        const nombre = document.getElementById('new-user-fullname')?.value;
        const username = document.getElementById('new-user-username')?.value;
        const correo = document.getElementById('new-user-email')?.value;
        const rol = document.getElementById('new-user-role')?.value || 'USUARIO';
        const password = document.getElementById('new-user-password')?.value;

        if (await this.adminController.createSystemUser({ nombre, username, correo, password, rol })) {
          formNewUser.reset();
        }
      });
    }

    // Baja lógica de Usuario / Administrador en RDS
    document.getElementById('admin-users-tbody')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-deactivate-user-id]');
      if (!btn) return;
      const userId = Number(btn.getAttribute('data-deactivate-user-id'));
      if (!userId) return;
      if (!window.confirm(`¿Dar de baja al usuario #${userId}? Se cerrarán sus sesiones activas.`)) return;
      await this.adminController.deactivateSystemUser(userId);
    });

    // Formulario Alta de Cliente Comprador
    const formNewClient = document.getElementById('form-admin-new-client');
    if (formNewClient) {
      formNewClient.addEventListener('submit', (e) => {
        e.preventDefault();
        const nombre = document.getElementById('new-client-name')?.value;
        const correo = document.getElementById('new-client-email')?.value;
        if (this.adminController.registerClient({ nombre, correo })) {
          formNewClient.reset();
        }
      });
    }

    // Formulario Asignación de Unidad a Comprador
    const formAssignUnit = document.getElementById('form-admin-assign-unit');
    if (formAssignUnit) {
      formAssignUnit.addEventListener('submit', (e) => {
        e.preventDefault();
        const id_vehiculo = document.getElementById('assign-unit-select')?.value;
        const id_cliente = document.getElementById('assign-client-select')?.value;
        const estado_comercial = document.getElementById('assign-status-select')?.value;
        this.adminController.assignUnitToClient({ id_vehiculo, id_cliente, estado_comercial });
      });
    }

    // Editor Visual de DEMOs en RDS
    const adminDemoSelect = document.getElementById('admin-demo-select');
    const formEditDemo = document.getElementById('form-admin-edit-demo');
    if (adminDemoSelect) {
      adminDemoSelect.addEventListener('change', (e) => {
        if (formEditDemo) formEditDemo.hidden = true;
        this.adminController.loadDemoStepsForEditor(Number(e.target.value));
      });
    }

    document.getElementById('btn-edit-demo')?.addEventListener('click', () => {
      if (!formEditDemo) return;
      const snap = this.adminController.getSnapshot();
      const currentDemo = snap.demos.find((d) => Number(d.id_demo) === Number(snap.editingDemoId));
      if (!currentDemo) return;
      const nameInput = document.getElementById('edit-demo-name');
      const descInput = document.getElementById('edit-demo-desc');
      if (nameInput) nameInput.value = currentDemo.nombre || '';
      if (descInput) descInput.value = currentDemo.descripcion || '';
      formEditDemo.hidden = !formEditDemo.hidden;
    });

    document.getElementById('btn-cancel-edit-demo')?.addEventListener('click', () => {
      if (formEditDemo) formEditDemo.hidden = true;
    });

    if (formEditDemo) {
      formEditDemo.addEventListener('submit', async (e) => {
        e.preventDefault();
        const nombre = document.getElementById('edit-demo-name')?.value;
        const descripcion = document.getElementById('edit-demo-desc')?.value;
        if (await this.adminController.updateEditingDemo({ nombre, descripcion })) {
          formEditDemo.hidden = true;
        }
      });
    }

    document.getElementById('btn-delete-demo')?.addEventListener('click', async () => {
      const snap = this.adminController.getSnapshot();
      const currentDemo = snap.demos.find((d) => Number(d.id_demo) === Number(snap.editingDemoId));
      const label = currentDemo ? `"${currentDemo.nombre}"` : `#${snap.editingDemoId}`;
      if (!window.confirm(`¿Eliminar la DEMO ${label}?`)) return;
      await this.adminController.deleteEditingDemo();
    });

    const formNewDemo = document.getElementById('form-admin-new-demo');
    if (formNewDemo) {
      formNewDemo.addEventListener('submit', async (e) => {
        e.preventDefault();
        const nombre = document.getElementById('new-demo-name')?.value;
        const descripcion = document.getElementById('new-demo-desc')?.value;
        if (await this.adminController.createNewDemo({ nombre, descripcion })) {
          formNewDemo.reset();
        }
      });
    }

    const formAddDemoStep = document.getElementById('form-admin-add-demo-step');
    if (formAddDemoStep) {
      formAddDemoStep.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id_comando = document.getElementById('admin-step-cmd-select')?.value;
        const orden = document.getElementById('admin-step-order')?.value;
        const duracion_ms = document.getElementById('admin-step-duration')?.value;
        const pausa_ms = document.getElementById('admin-step-pause')?.value;

        await this.adminController.addStepToEditingDemo({
          id_comando,
          orden,
          duracion_ms,
          pausa_ms
        });
      });
    }

    const demoStepsTbody = document.getElementById('admin-demo-steps-tbody');
    if (demoStepsTbody) {
      demoStepsTbody.addEventListener('click', (e) => {
        const delBtn = e.target.closest('[data-delete-demo-step]');
        if (delBtn) {
          const stepId = Number(delBtn.getAttribute('data-delete-demo-step'));
          this.adminController.removeStepFromEditingDemo(stepId);
        }
      });
    }

    // Sesión temporal de exhibición para Invitado
    const btnStartGuest = document.getElementById('btn-start-guest-session');
    if (btnStartGuest) {
      btnStartGuest.addEventListener('click', () => {
        this.adminController.startGuestExhibitionSession();
      });
    }

    const btnEndGuest = document.getElementById('btn-end-guest-session');
    if (btnEndGuest) {
      btnEndGuest.addEventListener('click', () => {
        this.adminController.endGuestExhibitionSession('FINALIZADA_POR_INVITADO');
      });
    }

    // Botones de verificación rápida de seguridad (P12, P13, P14)
    document.querySelectorAll('[data-sec-test]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const scenario = btn.getAttribute('data-sec-test');
        this.adminController.runSecurityVerificationScenario(scenario);
      });
    });
  }

  /**
   * Ejecuta localmente sobre el gemelo digital 3D los pasos de la DEMO seleccionada
   * cuando la aplicación está en MODO DEMO Local (sin tráfico físico).
   */
  startLocalDemoPreview() {
    this.stopLocalDemoPreview();
    const token = ++this.localDemoRunToken;
    const steps = Array.isArray(this.demoController.selectedDemoSteps) && this.demoController.selectedDemoSteps.length > 0
      ? this.demoController.selectedDemoSteps
      : [
          { orden: 1, codigo: 7, comando: 'Girar torre izquierda', duracion_ms: 1400, pausa_ms: 400 },
          { orden: 2, codigo: 5, comando: 'Mover brazo arriba', duracion_ms: 1200, pausa_ms: 400 },
          { orden: 3, codigo: 6, comando: 'Mover brazo abajo', duracion_ms: 1200, pausa_ms: 400 },
          { orden: 4, codigo: 8, comando: 'Girar torre derecha', duracion_ms: 1400, pausa_ms: 300 }
        ];

    const btnStart = document.getElementById('btn-start-demo');
    const btnCancel = document.getElementById('btn-cancel-demo');
    const banner = document.getElementById('demo-active-banner');
    const stepEl = document.getElementById('demo-active-step');
    const progressEl = document.getElementById('demo-progress-bar');

    if (btnStart) btnStart.disabled = true;
    if (btnCancel) btnCancel.disabled = false;
    if (banner) banner.hidden = false;

    const runStep = (idx) => {
      if (token !== this.localDemoRunToken) return;
      if (idx >= steps.length) {
        this.stopLocalDemoPreview('DEMO Local finalizada');
        return;
      }

      const step = steps[idx];
      const code = Number(step.codigo ?? step.id_comando);
      const label = step.comando || `Paso ${idx + 1}`;
      const dur = Math.max(300, Number(step.duracion_ms) || 1200);
      const pause = Math.max(0, Number(step.pausa_ms) || 400);

      if (stepEl) stepEl.textContent = `Paso ${idx + 1}/${steps.length}: ${label}`;
      if (progressEl) progressEl.style.width = `${Math.round(((idx + 1) / steps.length) * 100)}%`;

      this.digitalTwin.applyLocalDemoCommand(code, `${label} [DEMO]`);

      this.localDemoTimer = setTimeout(() => {
        if (token !== this.localDemoRunToken) return;
        this.digitalTwin.motion.haltImmediate('DEMO');
        this.localDemoTimer = setTimeout(() => runStep(idx + 1), pause);
      }, dur);
    };

    runStep(0);
  }

  stopLocalDemoPreview(reason = null) {
    this.localDemoRunToken += 1;
    if (this.localDemoTimer) {
      clearTimeout(this.localDemoTimer);
      this.localDemoTimer = null;
    }
    this.digitalTwin.motion.haltImmediate('STOP');
    const btnStart = document.getElementById('btn-start-demo');
    const btnCancel = document.getElementById('btn-cancel-demo');
    const banner = document.getElementById('demo-active-banner');
    if (btnStart) btnStart.disabled = false;
    if (btnCancel) btnCancel.disabled = true;
    if (banner && reason) banner.hidden = true;
  }

  /**
   * Centraliza el despacho entre modo DEMO local (predeterminado sin tráfico físico)
   * y modo REAL armado (envío REST + actualización exclusiva por WSS).
   */
  dispatchControlAction(code, source = 'BUTTON', label = null, meta = null) {
    if (Number(code) === 12) {
      this.executeDemoFromControl(meta?.demoNumber ?? null);
      return;
    }
    if (!this.digitalTwin.isRealModeArmed()) {
      this.digitalTwin.applyLocalDemoCommand(code, label, {
        continuous: Boolean(meta?.continuous)
      });
      this.monitoringController.recordLocalCommand({ code, source, label });
      return;
    }
    this.commandDispatcher.dispatchCommand(code, source);
  }

  /**
   * Selecciona (si se indicó número) y ejecuta la DEMO en modo DEMO Local o REAL Armado.
   * @param {number|null} demoNumber
   */
  async executeDemoFromControl(demoNumber = null) {
    const auth = this.adminController.authorizeVehicleOperation(APP_CONFIG.VEHICLE_ID, 99);
    if (!auth.allowed) {
      this.ui.renderOperationFeedback({
        type: 'danger',
        stage: 'ERROR',
        title: 'Ejecución DEMO restringida',
        message: auth.reason
      });
      return;
    }

    const demos = Array.isArray(this.demoController.demos) ? this.demoController.demos : [];
    if (demoNumber && demos.length > 0) {
      const targetDemo =
        demos.find((d) => Number(d.id_demo) === Number(demoNumber)) ||
        demos[Number(demoNumber) - 1] ||
        null;
      if (targetDemo) {
        const targetId = Number(targetDemo.id_demo);
        const mainDemoSelect = document.getElementById('demo-select');
        const sensorDemoSelect = document.getElementById('sensor-demo-select');
        if (mainDemoSelect) mainDemoSelect.value = String(targetId);
        if (sensorDemoSelect) sensorDemoSelect.value = String(targetId);
        await this.demoController.selectDemo(targetId, { silent: true });
      }
    }

    if (!this.digitalTwin.isRealModeArmed()) {
      this.startLocalDemoPreview();
      return;
    }
    await this.demoController.startSelectedDemo();
  }

  /**
   * Procesa los mensajes recibidos desde `wss://vehiculo-iot-api.duckdns.org/ws/vehiculos/1`
   * y los distribuye hacia CONTROL (4.1) y MONITOREO (4.2).
   * @param {object} wsEvent Evento JSON
   */
  handleIncomingWebSocketEvent(wsEvent) {
    this.ui.appendWsEventLog(wsEvent);
    this.monitoringController.handleWebSocketEvent(wsEvent);
    this.digitalTwin.handleWebSocketEvent(wsEvent);

    if (wsEvent.tipo === 'estado_inicial') {
      const firstRecord = Array.isArray(wsEvent.estado) && wsEvent.estado[0] ? wsEvent.estado[0] : null;
      if (firstRecord) {
        this.ui.renderLastKnownStatus({
          comando: firstRecord.comando,
          codigo: firstRecord.codigo,
          timestamp: firstRecord.fecha_actualizacion || wsEvent.timestamp
        });
      }
      return;
    }

    if (wsEvent.tipo === 'movimiento_individual') {
      this.ui.markWsEventStageReceived();
      this.ui.renderLastKnownStatus({
        comando: wsEvent.comando,
        codigo: wsEvent.codigo,
        timestamp: wsEvent.timestamp
      });
      return;
    }

    if (wsEvent.tipo === 'detener') {
      this.ui.markWsEventStageReceived();
      this.ui.renderLastKnownStatus({
        comando: wsEvent.comando || 'Detener',
        codigo: wsEvent.codigo ?? 0,
        timestamp: wsEvent.timestamp
      });
      return;
    }

    if (wsEvent.tipo && wsEvent.tipo.startsWith('demo_')) {
      this.ui.markWsEventStageReceived();
      if (wsEvent.tipo === 'demo_paso') {
        this.ui.renderLastKnownStatus({
          comando: `${wsEvent.comando} [DEMO]`,
          codigo: wsEvent.codigo,
          timestamp: wsEvent.timestamp
        });
      }
      this.demoController.handleWebSocketEvent(wsEvent);
    }
  }

  handleControlModalitySwitch(nextSource) {
    if (nextSource !== INPUT_SOURCES.VOICE) {
      this.voiceModality?.stop();
    }
    if (nextSource !== INPUT_SOURCES.GESTURES) {
      this.gesturesModality?.stop();
    }

    const joyDeck = document.getElementById('control-joystick-deck');
    const sensorDeck = document.getElementById('control-sensors-deck');
    const voiceDeck = document.getElementById('control-voice-deck');
    const gesturesDeck = document.getElementById('control-gestures-deck');
    const twinBox = document.getElementById('twin-mini-stage-box');
    const hostJoy = document.getElementById('twin-host-joystick');
    const hostSensors = document.getElementById('twin-host-sensors');
    const hostVoice = document.getElementById('twin-host-voice');
    const hostGestures = document.getElementById('twin-host-gestures');

    const isSensors = nextSource === INPUT_SOURCES.GYRO;
    const isVoice = nextSource === INPUT_SOURCES.VOICE;
    const isGestures = nextSource === INPUT_SOURCES.GESTURES;
    if (joyDeck) joyDeck.hidden = isSensors || isVoice || isGestures;
    if (sensorDeck) sensorDeck.hidden = !isSensors;
    if (voiceDeck) voiceDeck.hidden = !isVoice;
    if (gesturesDeck) gesturesDeck.hidden = !isGestures;

    if (twinBox) {
      if (isSensors && hostSensors) {
        hostSensors.appendChild(twinBox);
        const mainDemoSel = document.getElementById('demo-select');
        const sensorDemoSel = document.getElementById('sensor-demo-select');
        if (mainDemoSel && sensorDemoSel) {
          sensorDemoSel.innerHTML = mainDemoSel.innerHTML;
          sensorDemoSel.value = mainDemoSel.value;
        }
      } else if (isVoice && hostVoice) {
        hostVoice.appendChild(twinBox);
        this.drawIdleVoiceWaveform();
      } else if (isGestures && hostGestures) {
        hostGestures.appendChild(twinBox);
      } else if (hostJoy) {
        hostJoy.appendChild(twinBox);
      }
      if (this.activeView === 'control') {
        requestAnimationFrame(() => this.digitalTwin.mountToSlot('mini'));
      }
    }
  }

  renderGesturesUi({ state, status, gestureText, activeCode } = {}) {
    const badge = document.getElementById('gesture-camera-badge');
    const btnCam = document.getElementById('btn-gesture-camera');
    const label = document.getElementById('gesture-detected-label');

    if (badge && status) {
      badge.textContent = status;
      badge.className =
        state === 'ready' || state === 'moving'
          ? 'badge rounded-pill text-bg-success'
          : state === 'loading'
          ? 'badge rounded-pill text-bg-warning'
          : state === 'error'
          ? 'badge rounded-pill text-bg-danger'
          : 'badge rounded-pill text-bg-secondary';
    }

    if (btnCam) {
      const active = state === 'ready' || state === 'moving' || state === 'loading';
      btnCam.innerHTML = active
        ? '<i class="bi bi-camera-video-off-fill me-1" aria-hidden="true"></i>Pausar'
        : '<i class="bi bi-camera-video-fill me-1" aria-hidden="true"></i>Activar';
      btnCam.classList.toggle('btn-outline-light', active);
      btnCam.classList.toggle('btn-purple-primary', !active);
    }

    if (label && gestureText) {
      label.textContent = gestureText;
    }

    document.querySelectorAll('[data-gesture-code]').forEach((card) => {
      const code = Number(card.getAttribute('data-gesture-code'));
      const isActive = activeCode !== null && activeCode !== undefined && code === Number(activeCode);
      card.classList.toggle('border-purple', isActive);
      card.classList.toggle('border-secondary', !isActive);
      card.style.background = isActive ? 'rgba(168,85,247,0.24)' : 'transparent';
      card.style.boxShadow = isActive ? '0 0 12px rgba(168,85,247,0.45)' : 'none';
    });
  }

  renderVoiceUi({ state, status, transcript, command, waveform, rms } = {}) {
    const pillEl = document.getElementById('voice-status-pill');
    const micBtn = document.getElementById('btn-voice-mic');
    if (pillEl && status) {
      pillEl.textContent = status;
      pillEl.className =
        state === 'awake'
          ? 'badge rounded-pill text-bg-success px-3 py-2'
          : state === 'moving'
          ? 'badge rounded-pill text-bg-warning px-3 py-2'
          : state === 'error'
          ? 'badge rounded-pill text-bg-danger px-3 py-2'
          : 'badge rounded-pill text-bg-dark border border-success px-3 py-2';
    }
    if (micBtn && state) {
      const glow =
        state === 'awake'
          ? '0 0 0 9px rgba(34,197,94,0.22), 0 0 36px rgba(34,197,94,0.7), inset 0 0 18px rgba(74,222,128,0.3)'
          : state === 'moving'
          ? '0 0 0 9px rgba(245,158,11,0.22), 0 0 36px rgba(245,158,11,0.65), inset 0 0 18px rgba(251,191,36,0.3)'
          : state === 'listening'
          ? '0 0 0 9px rgba(168,85,247,0.24), 0 0 36px rgba(168,85,247,0.7), inset 0 0 18px rgba(192,132,252,0.35)'
          : '0 0 0 7px rgba(168,85,247,0.16), 0 0 32px rgba(168,85,247,0.55), inset 0 0 18px rgba(192,132,252,0.28)';
      micBtn.style.borderColor =
        state === 'awake' ? '#22c55e' : state === 'moving' ? '#fbbf24' : state === 'listening' ? '#c084fc' : '#a855f7';
      micBtn.style.boxShadow = glow;
      if (state === 'idle') this.drawIdleVoiceWaveform();
    }
    if (transcript !== undefined) {
      const tEl = document.getElementById('voice-transcript-text');
      if (tEl) tEl.textContent = transcript ? `"${transcript}"` : '—';
    }
    if (command !== undefined) {
      const cmdEl = document.getElementById('voice-cmd-pill');
      if (cmdEl) {
        if (command) {
          cmdEl.textContent = `✔ ${command.label} (#${command.code === 0 ? 13 : command.code})`;
          cmdEl.className = 'badge rounded-pill text-bg-success px-3 py-2 fs-6';
        } else {
          cmdEl.textContent = 'Sin orden activa';
          cmdEl.className = 'badge rounded-pill text-bg-secondary px-3 py-2 fs-6';
        }
      }
    }
    if (waveform) {
      const canvas = document.getElementById('voice-wave-canvas');
      const ctx = canvas?.getContext('2d');
      if (canvas && ctx) {
        const { width, height } = canvas;
        ctx.clearRect(0, 0, width, height);
        const midY = height / 2;
        const centerX = width / 2;
        const ringGap = 54;
        const barCount = 14;
        const step = (centerX - ringGap - 12) / barCount;
        for (let i = 0; i < barCount; i += 1) {
          const sampleIdx = Math.floor((i / barCount) * waveform.length);
          const norm = Math.abs((waveform[sampleIdx] - 128) / 128);
          const env = Math.sin(((barCount - i) / barCount) * Math.PI * 0.85);
          const barH = Math.max(5, Math.min(midY - 8, (norm * 165 + (rms || 0) * 340) * (0.45 + env * 0.85)));
          ctx.fillStyle = (rms || 0) > 0.008 ? '#fbbf24' : '#c084fc';
          ctx.globalAlpha = 0.45 + (1 - i / barCount) * 0.55;
          const offset = ringGap + i * step;
          const barW = Math.max(3, step * 0.48);
          ctx.beginPath();
          ctx.roundRect(centerX + offset, midY - barH, barW, barH * 2, 3);
          ctx.fill();
          ctx.beginPath();
          ctx.roundRect(centerX - offset - barW, midY - barH, barW, barH * 2, 3);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }
  }

  drawIdleVoiceWaveform() {
    const canvas = document.getElementById('voice-wave-canvas');
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const { width, height } = canvas;
    ctx.clearRect(0, 0, width, height);
    const midY = height / 2;
    const centerX = width / 2;
    const ringGap = 54;
    const barCount = 14;
    const step = (centerX - ringGap - 12) / barCount;
    const pattern = [0.75, 0.55, 0.9, 0.45, 0.7, 0.95, 0.5, 0.8, 0.4, 0.65, 0.35, 0.5, 0.3, 0.22];
    for (let i = 0; i < barCount; i += 1) {
      const barH = 7 + (pattern[i] || 0.2) * 28;
      const offset = ringGap + i * step;
      const barW = Math.max(3, step * 0.46);
      ctx.fillStyle = i % 3 === 0 ? '#c084fc' : '#8b5cf6';
      ctx.globalAlpha = 0.3 + (1 - i / barCount) * 0.45;
      ctx.beginPath();
      ctx.roundRect(centerX + offset, midY - barH, barW, barH * 2, 3);
      ctx.fill();
      ctx.beginPath();
      ctx.roundRect(centerX - offset - barW, midY - barH, barW, barH * 2, 3);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  renderSensorTelemetry({ beta = 0, gamma = 0, alpha = 0, label = 'NEUTRAL', holdActive = false } = {}) {
    const xEl = document.getElementById('sensor-val-x');
    const yEl = document.getElementById('sensor-val-y');
    const zEl = document.getElementById('sensor-val-z');
    const pillEl = document.getElementById('sensor-status-pill');
    const actionEl = document.getElementById('sensor-active-action');

    if (xEl) xEl.textContent = `${Number(gamma).toFixed(1)}°`;
    if (yEl) yEl.textContent = `${Number(beta).toFixed(1)}°`;
    if (zEl) zEl.textContent = `${Number(alpha).toFixed(1)}°`;
    if (actionEl) actionEl.textContent = label || 'NEUTRAL';
    if (pillEl) {
      if (!holdActive) {
        pillEl.textContent = 'En espera';
        pillEl.className = 'badge rounded-pill text-bg-secondary px-2 py-1';
      } else if (!label || label === 'NEUTRAL') {
        pillEl.textContent = 'Activo · Neutral';
        pillEl.className = 'badge rounded-pill text-bg-success px-2 py-1';
      } else {
        pillEl.textContent = 'Ejecutando';
        pillEl.className = 'badge rounded-pill text-bg-warning px-2 py-1';
      }
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const app = new ExcavatorControlApp();
  app.init();
});
