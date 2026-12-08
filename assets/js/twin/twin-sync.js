/**
 * @file twin-sync.js
 * @description Módulo de sincronización WSS/REST para el Gemelo Digital (Práctica 5.4).
 * Responsabilidades:
 *   - Filtrado por vehículo autorizado y tipos de evento válidos.
 *   - Deduplicación de eventos repetidos e ignorado de paquetes obsoletos.
 *   - Medición de latencia de recepción/renderizado.
 *   - Distinción explícita entre Solicitud, Aceptación HTTP, Reporte WSS y Pose Estimada.
 */

const VALID_EVENT_TYPES = new Set([
  'estado_inicial',
  'movimiento_individual',
  'detener',
  'demo_inicio',
  'demo_paso',
  'demo_fin',
  'demo_cancelada'
]);

export class TwinSyncManager {
  /**
   * @param {object} [options]
   * @param {number} [options.vehicleId=1]
   */
  constructor({ vehicleId = 1 } = {}) {
    this.vehicleId = Number(vehicleId);
    this.seenKeys = new Map();
    this.lastEventTsMs = 0;
    this.lastLatencyMs = null;
    this.poseLabel = 'Pose estimada (sin sensores)';
    this.commandStage = 'EN ESPERA';
    this.ignoredCount = 0;
  }

  /**
   * Valida si un evento WSS entrante corresponde al vehículo, no está duplicado ni es obsoleto.
   * @param {object} wsEvent
   * @param {number} [nowMs=Date.now()]
   * @returns {{ accepted: boolean, reason?: string, latencyMs?: number|null }}
   */
  evaluateIncomingEvent(wsEvent, nowMs = Date.now()) {
    if (!wsEvent || typeof wsEvent !== 'object') {
      this.ignoredCount += 1;
      return { accepted: false, reason: 'INVALID_PAYLOAD' };
    }

    const tipo = wsEvent.tipo;
    if (!VALID_EVENT_TYPES.has(tipo)) {
      this.ignoredCount += 1;
      return { accepted: false, reason: 'UNKNOWN_TYPE' };
    }

    // Filtrar por vehículo si el evento incluye id_vehiculo
    if (wsEvent.id_vehiculo !== undefined && Number(wsEvent.id_vehiculo) !== this.vehicleId) {
      this.ignoredCount += 1;
      return { accepted: false, reason: 'OTHER_VEHICLE' };
    }

    // Construir clave de deduplicación
    const eventId = wsEvent.id_movimiento ?? wsEvent.id_historial ?? wsEvent.secuencia ?? null;
    const dedupKey = eventId !== null
      ? `${tipo}:id:${eventId}`
      : `${tipo}:${wsEvent.codigo ?? ''}:${wsEvent.timestamp ?? ''}`;

    const prevSeenAt = this.seenKeys.get(dedupKey);
    if (prevSeenAt !== undefined && nowMs - prevSeenAt < 4000) {
      this.ignoredCount += 1;
      return { accepted: false, reason: 'DUPLICATE' };
    }

    // Verificar orden temporal para evitar eventos obsoletos (excepto estado_inicial / detener)
    let eventTsMs = null;
    if (wsEvent.timestamp) {
      const parsed = Date.parse(wsEvent.timestamp);
      if (Number.isFinite(parsed)) {
        eventTsMs = parsed;
        if (tipo !== 'estado_inicial' && tipo !== 'detener' && parsed < this.lastEventTsMs - 2000) {
          this.ignoredCount += 1;
          return { accepted: false, reason: 'STALE_EVENT' };
        }
        this.lastEventTsMs = Math.max(this.lastEventTsMs, parsed);
      }
    }

    this.seenKeys.set(dedupKey, nowMs);
    if (this.seenKeys.size > 60) {
      const oldestKey = this.seenKeys.keys().next().value;
      this.seenKeys.delete(oldestKey);
    }

    const latencyMs = eventTsMs !== null ? Math.max(0, Math.min(nowMs - eventTsMs, 60000)) : null;
    this.lastLatencyMs = latencyMs;
    this.commandStage = tipo === 'detener' ? 'PARO REPORTADO (WSS)' : 'REPORTADO (WSS)';
    this.poseLabel = 'Pose estimada (sin sensores)';

    return {
      accepted: true,
      latencyMs
    };
  }

  markReconnectReset() {
    this.lastEventTsMs = 0;
    this.commandStage = 'RECONECTADO · POSE DESCONOCIDA';
    this.poseLabel = 'Pose estimada (pendiente de telemetría)';
  }

  getSyncSnapshot() {
    return {
      commandStage: this.commandStage,
      poseLabel: this.poseLabel,
      lastLatencyMs: this.lastLatencyMs,
      ignoredCount: this.ignoredCount
    };
  }
}
