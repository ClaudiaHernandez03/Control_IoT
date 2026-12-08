/**
 * @file twin.unit.test.mjs
 * @description Pruebas unitarias de cinemática (twin-motion.js) y sincronización WSS (twin-sync.js)
 * para la Práctica 5.4 — Gemelo Digital.
 */

import assert from 'node:assert/strict';
import { TwinMotionEngine, JOINT_LIMITS } from '../assets/js/twin/twin-motion.js';
import { TwinSyncManager } from '../assets/js/twin/twin-sync.js';

console.log('=== PRUEBAS UNITARIAS GEMELO DIGITAL 5.4 ===');

// 1. Cinemática: límites de torre (310° => ±155°)
const motion = new TwinMotionEngine();
motion.applyCommand(10, { mode: 'DEMO', durationMs: 5000 }); // Girar torre izquierda
for (let i = 0; i < 200; i++) {
  motion.step(0.05);
}
assert.ok(
  motion.state.turretYaw <= JOINT_LIMITS.TURRET_MAX_RAD + 1e-6,
  'La torre no debe exceder +155°'
);
assert.equal(motion.state.limitReached, 'Límite torre +155° (310°)');

// 2. Cinemática diferencial de orugas: Avanzar (#9) y STOP
motion.resetPose();
motion.applyCommand(9, { mode: 'DEMO', durationMs: 1000 });
motion.step(0.05);
assert.ok(motion.state.posZ > 0, 'Avanzar (#9) debe desplazar en +Z');

motion.haltImmediate('STOP');
const frozenZ = motion.state.posZ;
motion.step(0.05);
assert.equal(motion.state.posZ, frozenZ, 'STOP debe congelar inmediatamente la cinemática');

// 3. Expiración por duración autorizada (sin STOP explícito)
motion.resetPose();
motion.applyCommand(1, { mode: 'REAL', durationMs: 250 });
for (let i = 0; i < 10; i++) motion.step(0.05); // 500ms > 250ms
assert.equal(motion.state.activeCode, null, 'El movimiento debe expirar tras vencer la duración autorizada');

// 4. Sincronización WSS: filtrado, deduplicación y eventos obsoletos
const sync = new TwinSyncManager({ vehicleId: 1 });

const otherVeh = sync.evaluateIncomingEvent({
  tipo: 'movimiento_individual',
  id_vehiculo: 2,
  codigo: 9
});
assert.equal(otherVeh.accepted, false);
assert.equal(otherVeh.reason, 'OTHER_VEHICLE');

const validEvt = sync.evaluateIncomingEvent({
  tipo: 'movimiento_individual',
  id_vehiculo: 1,
  id_movimiento: 501,
  codigo: 9,
  timestamp: new Date(Date.now() - 40).toISOString()
});
assert.equal(validEvt.accepted, true);

const dupEvt = sync.evaluateIncomingEvent({
  tipo: 'movimiento_individual',
  id_vehiculo: 1,
  id_movimiento: 501,
  codigo: 9
});
assert.equal(dupEvt.accepted, false);
assert.equal(dupEvt.reason, 'DUPLICATE');

const staleEvt = sync.evaluateIncomingEvent({
  tipo: 'movimiento_individual',
  id_vehiculo: 1,
  id_movimiento: 499,
  codigo: 11,
  timestamp: new Date(Date.now() - 10000).toISOString()
});
assert.equal(staleEvt.accepted, false);
assert.equal(staleEvt.reason, 'STALE_EVENT');

console.log('✓ Todas las pruebas unitarias de twin-motion y twin-sync pasaron.');
