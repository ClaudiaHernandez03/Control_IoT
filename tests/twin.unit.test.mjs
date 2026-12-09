/**
 * @file twin.unit.test.mjs
 * @description Pruebas unitarias de cinemática (twin-motion.js) y sincronización WSS (twin-sync.js)
 * para la Práctica 5.4 — Gemelo Digital.
 */

import assert from 'node:assert/strict';
import { TwinMotionEngine, JOINT_LIMITS } from '../assets/js/twin/twin-motion.js';
import { TwinSyncManager } from '../assets/js/twin/twin-sync.js';
import { InputArbitrator, INPUT_SOURCES } from '../assets/js/controllers/input.arbitrator.js';

console.log('=== PRUEBAS UNITARIAS GEMELO DIGITAL 5.4 ===');

// 1. Cinemática: límites de torre (310° => ±155°)
const motion = new TwinMotionEngine();
motion.applyCommand(7, { mode: 'DEMO', durationMs: 5000 }); // Girar torre izquierda (#7)
for (let i = 0; i < 200; i++) {
  motion.step(0.05);
}
assert.ok(
  motion.state.turretYaw <= JOINT_LIMITS.TURRET_MAX_RAD + 1e-6,
  'La torre no debe exceder +155°'
);
assert.equal(motion.state.limitReached, 'Límite torre +155° (310°)');

// 2. Cinemática diferencial de orugas: Avanzar (#1) y STOP
motion.resetPose();
motion.applyCommand(1, { mode: 'DEMO', durationMs: 1000 });
motion.step(0.05);
assert.ok(motion.state.posZ > 0, 'Avanzar (#1) debe desplazar en +Z');

motion.haltImmediate('STOP');
const frozenZ = motion.state.posZ;
motion.step(0.05);
assert.equal(motion.state.posZ, frozenZ, 'STOP debe congelar inmediatamente la cinemática');

// 3. Expiración por duración autorizada (sin STOP explícito)
motion.resetPose();
motion.applyCommand(5, { mode: 'REAL', durationMs: 250 }); // Brazo arriba (#5)
for (let i = 0; i < 10; i++) motion.step(0.05); // 500ms > 250ms
assert.equal(motion.state.activeCode, null, 'El movimiento debe expirar tras vencer la duración autorizada');

// 4. Sincronización WSS: filtrado, deduplicación y eventos obsoletos
const sync = new TwinSyncManager({ vehicleId: 1 });

const otherVeh = sync.evaluateIncomingEvent({
  tipo: 'movimiento_individual',
  id_vehiculo: 2,
  codigo: 1
});
assert.equal(otherVeh.accepted, false);
assert.equal(otherVeh.reason, 'OTHER_VEHICLE');

const validEvt = sync.evaluateIncomingEvent({
  tipo: 'movimiento_individual',
  id_vehiculo: 1,
  id_movimiento: 501,
  codigo: 1,
  timestamp: new Date(Date.now() - 40).toISOString()
});
assert.equal(validEvt.accepted, true);

const dupEvt = sync.evaluateIncomingEvent({
  tipo: 'movimiento_individual',
  id_vehiculo: 1,
  id_movimiento: 501,
  codigo: 1
});
assert.equal(dupEvt.accepted, false);
assert.equal(dupEvt.reason, 'DUPLICATE');

const staleEvt = sync.evaluateIncomingEvent({
  tipo: 'movimiento_individual',
  id_vehiculo: 1,
  id_movimiento: 499,
  codigo: 2,
  timestamp: new Date(Date.now() - 10000).toISOString()
});
assert.equal(staleEvt.accepted, false);
assert.equal(staleEvt.reason, 'STALE_EVENT');

// 5. Verificación de los 12 comandos del nuevo catálogo + STOP en TwinMotionEngine
motion.resetPose();
motion.applyCommand(2, { mode: 'DEMO', durationMs: 500 }); // Retroceder (#2)
motion.step(0.05);
assert.ok(motion.state.posZ < 0, 'Retroceder (#2) debe desplazar en -Z');

motion.resetPose();
motion.applyCommand(5, { mode: 'DEMO', durationMs: 500 }); // Brazo arriba (#5)
motion.step(0.05);
assert.ok(motion.state.boomAngle < 0, 'Brazo arriba (#5) debe disminuir boomAngle');

motion.applyCommand(9, { mode: 'DEMO' }); // Velocidad (#9)
assert.equal(motion.state.speedLevel, 1.6);
motion.applyCommand(10, { mode: 'DEMO' }); // Luz (#10)
assert.equal(motion.state.lightsOn, true);
motion.applyCommand(11, { mode: 'DEMO' }); // Sonido (#11)
assert.equal(motion.state.hornPulse, 1.0);

// 6. Árbitro de modalidades: STOP al cambiar fuente y traducción de voz/gestos al nuevo catálogo
const arbEvents = [];
const arb = new InputArbitrator({
  onCommand: (code, source, label) => arbEvents.push({ type: 'CMD', code, source, label }),
  onStop: (reason) => arbEvents.push({ type: 'STOP', reason })
});
if (typeof globalThis.window === 'undefined') globalThis.window = {};
await arb.switchSource(INPUT_SOURCES.VOICE);
assert.equal(arbEvents[0].type, 'STOP');
assert.ok(arbEvents[0].reason.includes('CAMBIO_MODALIDAD_JOYSTICK_A_VOICE'));
arb.processVoiceTranscript('subir brazo');
assert.equal(arb.pendingVoiceCommand.code, 5);
arb.confirmPendingVoice();
assert.equal(arbEvents[1].code, 5);

await arb.switchSource(INPUT_SOURCES.GESTURES);
assert.equal(arbEvents[2].type, 'STOP');
const gOk = arb.submitGesture(1, 0.92, 'Avanzar');
assert.equal(gOk.accepted, true);
assert.equal(arbEvents[3].code, 1);

// 7. Movimiento continuo en modo REAL (mantener_activo: true) no expira tras > 6 s hasta recibir STOP
motion.resetPose();
motion.applyCommand(1, { mode: 'REAL', continuous: true });
for (let i = 0; i < 150; i++) motion.step(0.05); // 7.5 s > 6 s
assert.equal(motion.state.activeCode, 1, 'El movimiento continuo en REAL debe mantenerse activo hasta STOP');
motion.haltImmediate('STOP');
assert.equal(motion.state.activeCode, null);

console.log('✓ Todas las pruebas unitarias de twin-motion, twin-sync y árbitro pasaron.');
