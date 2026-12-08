/**
 * @file twin-model.js
 * @description Modelo 3D articulado fiel a la excavadora física 1:64 "970 TOP / TRUCK" (17 cm × 4.5 cm × 8 cm).
 * Escala virtual: 1 unidad Three.js = 0.05 m (5 cm), por lo que:
 *   - Largo total: 3.40 u (17.0 cm)
 *   - Ancho total (orugas): 0.90 u (4.5 cm)
 *   - Altura total en pose estándar: 1.60 u (8.0 cm)
 *
 * Jerarquía cinemática estable (Req. 5.1 y 6.1):
 *   Excavator_970_TOP -> chassis -> [track_left, track_right, turret_pivot]
 *   turret_pivot -> [cab, boom_pivot]
 *   boom_pivot -> stick_pivot -> bucket_pivot
 */

import * as THREE from 'three';

export const PHYSICAL_SPECS = Object.freeze({
  MODEL_NAME: 'Excavadora Aleación 1:64 970 TOP',
  METERS_PER_UNIT: 0.05,
  LENGTH_CM: 17.0,
  WIDTH_CM: 4.5,
  HEIGHT_CM: 8.0,
  TRACK_SEPARATION_CM: 3.6,
  TURRET_MAX_DEG: 155 // Rotación física total 310° (±155°)
});

/**
 * Genera textura lateral fiel al cuerpo de la excavadora física: "970 TOP" + triángulo + rejillas.
 */
function createTurretSideDecalTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#e09a1e';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Texto "970" y "TOP"
  ctx.fillStyle = '#111827';
  ctx.font = '900 38px "Segoe UI", Arial, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('970', 18, 48);

  ctx.font = '700 14px "Segoe UI", Arial, sans-serif';
  ctx.fillText('TOP', 52, 68);

  // Triángulo de advertencia
  ctx.strokeStyle = '#374151';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(126, 26);
  ctx.lineTo(138, 48);
  ctx.lineTo(114, 48);
  ctx.closePath();
  ctx.stroke();

  // Rejillas verticales traseras
  ctx.fillStyle = '#1f2937';
  for (let i = 0; i < 4; i++) {
    ctx.fillRect(190 + i * 11, 28, 5, 42);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Genera textura fiel de la pluma: logotipo rojo/negro "TRUCK".
 */
function createBoomTruckDecalTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#e09a1e';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#dc2626';
  ctx.font = '900 34px "Segoe UI", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('T', 64, 34);

  ctx.fillStyle = '#111827';
  ctx.font = '900 28px "Segoe UI", Arial, sans-serif';
  ctx.fillText('RUCK', 124, 34);

  // Detalle rojo final
  ctx.fillStyle = '#dc2626';
  ctx.beginPath();
  ctx.moveTo(176, 20);
  ctx.lineTo(192, 34);
  ctx.lineTo(176, 48);
  ctx.closePath();
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Crea un cilindro hidráulico (camisa oscura + vástago cromado).
 */
function createHydraulicCylinder(barrelLength, rodLength, barrelRadius = 0.026, rodRadius = 0.015) {
  const group = new THREE.Group();

  const barrelMat = new THREE.MeshStandardMaterial({
    color: 0x262932,
    metalness: 0.72,
    roughness: 0.35
  });
  const rodMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    metalness: 0.94,
    roughness: 0.14
  });

  const barrelGeo = new THREE.CylinderGeometry(barrelRadius, barrelRadius, barrelLength, 12);
  barrelGeo.rotateX(Math.PI / 2);
  barrelGeo.translate(0, 0, barrelLength / 2);
  const barrel = new THREE.Mesh(barrelGeo, barrelMat);
  barrel.castShadow = true;

  const rodGeo = new THREE.CylinderGeometry(rodRadius, rodRadius, rodLength, 10);
  rodGeo.rotateX(Math.PI / 2);
  rodGeo.translate(0, 0, rodLength / 2);
  const rod = new THREE.Mesh(rodGeo, rodMat);
  rod.castShadow = true;

  const barrelRoot = new THREE.Group();
  barrelRoot.add(barrel);

  const rodRoot = new THREE.Group();
  rodRoot.add(rod);

  group.add(barrelRoot, rodRoot);
  return { group, barrelRoot, rodRoot };
}

/**
 * Construye el modelo 3D articulado completo de la excavadora 970 TOP.
 * @returns {object} Referencias a nodos nombrados, materiales, pistones, orugas y luces.
 */
export function buildExcavator970Model() {
  const root = new THREE.Group();
  root.name = 'Excavator_970_TOP';

  const materials = {
    amberBody: new THREE.MeshStandardMaterial({
      color: 0xe09a1e,
      metalness: 0.36,
      roughness: 0.34
    }),
    amberDark: new THREE.MeshStandardMaterial({
      color: 0xc27d0e,
      metalness: 0.38,
      roughness: 0.42
    }),
    cabWhite: new THREE.MeshStandardMaterial({
      color: 0xf1f5f9,
      metalness: 0.25,
      roughness: 0.32
    }),
    greyMetal: new THREE.MeshStandardMaterial({
      color: 0x4b5563,
      metalness: 0.68,
      roughness: 0.38
    }),
    darkFrame: new THREE.MeshStandardMaterial({
      color: 0x2a2e38,
      metalness: 0.62,
      roughness: 0.48
    }),
    rubberTrack: new THREE.MeshStandardMaterial({
      color: 0x14161c,
      metalness: 0.18,
      roughness: 0.88
    }),
    alloyBucket: new THREE.MeshStandardMaterial({
      color: 0x6b7280,
      metalness: 0.76,
      roughness: 0.34
    }),
    cabWindow: new THREE.MeshPhysicalMaterial({
      color: 0x0f172a,
      metalness: 0.15,
      roughness: 0.08,
      transparent: true,
      opacity: 0.78
    }),
    chrome: new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      metalness: 0.94,
      roughness: 0.14
    }),
    turretDecal: new THREE.MeshStandardMaterial({
      map: createTurretSideDecalTexture(),
      metalness: 0.28,
      roughness: 0.38
    }),
    boomDecal: new THREE.MeshStandardMaterial({
      map: createBoomTruckDecalTexture(),
      metalness: 0.28,
      roughness: 0.38
    }),
    beacon: new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.4,
      roughness: 0.2
    }),
    headlightLens: new THREE.MeshStandardMaterial({
      color: 0xfef08a,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.2
    })
  };

  // =========================================================================
  // 1. CHASSIS & ORUGAS (1.50 u largo x 0.90 u ancho = 7.5 cm x 4.5 cm)
  // =========================================================================
  const chassis = new THREE.Group();
  chassis.name = 'chassis';
  root.add(chassis);

  const centerHull = new THREE.Mesh(
    new THREE.BoxGeometry(0.54, 0.18, 0.72),
    materials.darkFrame
  );
  centerHull.position.set(0, 0.21, 0);
  centerHull.castShadow = true;
  centerHull.receiveShadow = true;
  chassis.add(centerHull);

  const slewRing = new THREE.Mesh(
    new THREE.CylinderGeometry(0.28, 0.31, 0.09, 24),
    materials.greyMetal
  );
  slewRing.position.set(0, 0.34, 0);
  slewRing.castShadow = true;
  chassis.add(slewRing);

  const trackCleats = { left: [], right: [] };

  [-0.36, 0.36].forEach((sideX, idx) => {
    const isLeft = idx === 0;
    const trackGroup = new THREE.Group();
    trackGroup.name = isLeft ? 'track_left' : 'track_right';
    trackGroup.position.set(sideX, 0, 0);

    // Bastidor lateral gris oscuro
    const trackFrame = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.18, 1.38),
      materials.darkFrame
    );
    trackFrame.position.set(0, 0.19, 0);
    trackFrame.castShadow = true;
    trackFrame.receiveShadow = true;
    trackGroup.add(trackFrame);

    // 4 Ventanas rectangulares características en la falda de cada oruga
    for (let w = 0; w < 4; w++) {
      const winZ = -0.36 + w * 0.24;
      const cutout = new THREE.Mesh(
        new THREE.BoxGeometry(0.175, 0.075, 0.11),
        materials.rubberTrack
      );
      cutout.position.set(0, 0.19, winZ);
      trackGroup.add(cutout);
    }

    // Ruedas motriz trasera y tensora delantera
    [-0.68, 0.68].forEach((zPos) => {
      const wheel = new THREE.Mesh(
        new THREE.CylinderGeometry(0.17, 0.17, 0.18, 18),
        materials.darkFrame
      );
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(0, 0.18, zPos);
      wheel.castShadow = true;
      trackGroup.add(wheel);

      const hub = new THREE.Mesh(
        new THREE.CylinderGeometry(0.07, 0.07, 0.195, 14),
        materials.greyMetal
      );
      hub.rotation.z = Math.PI / 2;
      hub.position.set(0, 0.18, zPos);
      trackGroup.add(hub);
    });

    // Bandas superior e inferior de goma ("Vía de Goma")
    const beltTop = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 0.04, 1.36),
      materials.rubberTrack
    );
    beltTop.position.set(0, 0.34, 0);
    trackGroup.add(beltTop);

    const beltBottom = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 0.04, 1.36),
      materials.rubberTrack
    );
    beltBottom.position.set(0, 0.02, 0);
    trackGroup.add(beltBottom);

    // 18 Zapatas animadas alrededor de la oruga
    const cleatCount = 18;
    const targetList = isLeft ? trackCleats.left : trackCleats.right;
    for (let c = 0; c < cleatCount; c++) {
      const cleat = new THREE.Mesh(
        new THREE.BoxGeometry(0.19, 0.022, 0.06),
        materials.rubberTrack
      );
      cleat.castShadow = true;
      trackGroup.add(cleat);
      targetList.push({ mesh: cleat, offset: c / cleatCount });
    }

    chassis.add(trackGroup);
  });

  // =========================================================================
  // 2. TURRET_PIVOT (Plataforma giratoria + Cabina Blanca + Cuerpo 970 TOP)
  // =========================================================================
  const turretPivot = new THREE.Group();
  turretPivot.name = 'turret_pivot';
  turretPivot.position.set(0, 0.39, 0);
  chassis.add(turretPivot);

  // Plataforma inferior gris
  const deck = new THREE.Mesh(
    new THREE.BoxGeometry(0.88, 0.08, 1.32),
    materials.greyMetal
  );
  deck.position.set(0, 0.04, -0.14);
  deck.castShadow = true;
  turretPivot.add(deck);

  // Cuerpo trasero amarillo ámbar (970 TOP)
  const rearBody = new THREE.Mesh(
    new THREE.BoxGeometry(0.84, 0.36, 0.82),
    materials.amberBody
  );
  rearBody.position.set(0, 0.26, -0.36);
  rearBody.castShadow = true;
  turretPivot.add(rearBody);

  // Calcomanías laterales "970 TOP"
  [-0.425, 0.425].forEach((xPos) => {
    const sideDecal = new THREE.Mesh(
      new THREE.PlaneGeometry(0.68, 0.26),
      materials.turretDecal
    );
    sideDecal.position.set(xPos, 0.26, -0.38);
    sideDecal.rotation.y = xPos > 0 ? Math.PI / 2 : -Math.PI / 2;
    turretPivot.add(sideDecal);
  });

  // Tapa superior gris del motor + puerto Tipo-C y botón de encendido decorativos
  const engineHatch = new THREE.Mesh(
    new THREE.BoxGeometry(0.56, 0.11, 0.54),
    materials.greyMetal
  );
  engineHatch.position.set(0.04, 0.49, -0.34);
  engineHatch.castShadow = true;
  turretPivot.add(engineHatch);

  const powerBtn = new THREE.Mesh(
    new THREE.CylinderGeometry(0.045, 0.045, 0.03, 14),
    materials.darkFrame
  );
  powerBtn.position.set(0.18, 0.45, -0.68);
  turretPivot.add(powerBtn);

  // Pasamanos negros superiores
  [-0.36, 0.36].forEach((rx) => {
    const rail = new THREE.Mesh(
      new THREE.BoxGeometry(0.025, 0.025, 0.62),
      materials.darkFrame
    );
    rail.position.set(rx, 0.48, -0.38);
    turretPivot.add(rail);
  });

  // CABINA BLANCA (lado izquierdo) con rejilla frontal gris
  const cab = new THREE.Group();
  cab.name = 'cab';
  cab.position.set(-0.24, 0.08, 0.24);

  const cabWhiteBody = new THREE.Mesh(
    new THREE.BoxGeometry(0.38, 0.54, 0.52),
    materials.cabWhite
  );
  cabWhiteBody.position.set(0, 0.27, 0);
  cabWhiteBody.castShadow = true;
  cab.add(cabWhiteBody);

  // Ventana lateral oscura
  const sideWin = new THREE.Mesh(
    new THREE.BoxGeometry(0.395, 0.3, 0.34),
    materials.cabWindow
  );
  sideWin.position.set(0, 0.32, 0.02);
  cab.add(sideWin);

  // Rejilla frontal gris (5 barras verticales características)
  const frontGrilleBase = new THREE.Mesh(
    new THREE.BoxGeometry(0.39, 0.06, 0.05),
    materials.greyMetal
  );
  frontGrilleBase.position.set(0, 0.06, 0.27);
  cab.add(frontGrilleBase);

  for (let g = -2; g <= 2; g++) {
    const bar = new THREE.Mesh(
      new THREE.BoxGeometry(0.026, 0.46, 0.035),
      materials.greyMetal
    );
    bar.position.set(g * 0.072, 0.29, 0.275);
    cab.add(bar);
  }

  // Techo protector gris con ranuras
  const roofGuard = new THREE.Mesh(
    new THREE.BoxGeometry(0.42, 0.045, 0.56),
    materials.greyMetal
  );
  roofGuard.position.set(0, 0.56, 0);
  roofGuard.castShadow = true;
  cab.add(roofGuard);

  // Indicador luminoso ámbar en el techo
  const beaconMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.042, 12, 12),
    materials.beacon
  );
  beaconMesh.position.set(0.05, 0.6, 0.06);
  cab.add(beaconMesh);

  const beaconLight = new THREE.PointLight(0xfbbf24, 0.5, 2.2);
  beaconLight.position.set(0.05, 0.66, 0.06);
  cab.add(beaconLight);

  // Luz frontal LED
  const cabSpotLight = new THREE.SpotLight(0xfef9c3, 0, 8, Math.PI / 4.5, 0.45, 1.4);
  cabSpotLight.position.set(0, 0.54, 0.3);
  const cabSpotTarget = new THREE.Object3D();
  cabSpotTarget.position.set(0, -0.2, 2.5);
  cab.add(cabSpotLight, cabSpotTarget);
  cabSpotLight.target = cabSpotTarget;

  const frontLens = new THREE.Mesh(
    new THREE.BoxGeometry(0.16, 0.04, 0.03),
    materials.headlightLens
  );
  frontLens.position.set(0, 0.54, 0.29);
  cab.add(frontLens);

  turretPivot.add(cab);

  // Soporte frontal derecho para la pluma
  const boomMount = new THREE.Mesh(
    new THREE.BoxGeometry(0.22, 0.28, 0.36),
    materials.amberDark
  );
  boomMount.position.set(0.16, 0.22, 0.22);
  boomMount.castShadow = true;
  turretPivot.add(boomMount);

  // =========================================================================
  // 3. BOOM_PIVOT (Pluma principal con calcomanía TRUCK + 2 pistones)
  // =========================================================================
  const boomPivot = new THREE.Group();
  boomPivot.name = 'boom_pivot';
  boomPivot.position.set(0.16, 0.28, 0.28);
  turretPivot.add(boomPivot);

  const boomLower = new THREE.Mesh(
    new THREE.BoxGeometry(0.15, 0.21, 0.78),
    materials.amberBody
  );
  boomLower.position.set(0, 0.31, 0.26);
  boomLower.rotation.x = -0.86;
  boomLower.castShadow = true;
  boomPivot.add(boomLower);

  const boomUpper = new THREE.Mesh(
    new THREE.BoxGeometry(0.14, 0.19, 0.84),
    materials.amberBody
  );
  boomUpper.position.set(0, 0.72, 0.85);
  boomUpper.rotation.x = -0.26;
  boomUpper.castShadow = true;
  boomPivot.add(boomUpper);

  // Calcomanía "TRUCK" en ambos lados de la pluma
  [-0.075, 0.075].forEach((bx) => {
    const decal = new THREE.Mesh(
      new THREE.PlaneGeometry(0.42, 0.12),
      materials.boomDecal
    );
    decal.position.set(bx, 0.69, 0.82);
    decal.rotation.y = bx > 0 ? Math.PI / 2 : -Math.PI / 2;
    boomPivot.add(decal);
  });

  // Pistones gemelos base de la pluma
  const hydraulics = [];
  const boomTurretL = new THREE.Object3D();
  boomTurretL.position.set(0.06, 0.16, 0.42);
  turretPivot.add(boomTurretL);

  const boomTurretR = new THREE.Object3D();
  boomTurretR.position.set(0.26, 0.16, 0.42);
  turretPivot.add(boomTurretR);

  const boomArmL = new THREE.Object3D();
  boomArmL.position.set(-0.09, 0.56, 0.56);
  boomPivot.add(boomArmL);

  const boomArmR = new THREE.Object3D();
  boomArmR.position.set(0.09, 0.56, 0.56);
  boomPivot.add(boomArmR);

  [
    [boomTurretL, boomArmL],
    [boomTurretR, boomArmR]
  ].forEach(([a, b]) => {
    const cyl = createHydraulicCylinder(0.44, 0.44, 0.028, 0.016);
    root.add(cyl.group);
    hydraulics.push({ cyl, anchorA: a, anchorB: b });
  });

  // =========================================================================
  // 4. STICK_PIVOT (Balancín secundario + pistón superior)
  // =========================================================================
  const stickPivot = new THREE.Group();
  stickPivot.name = 'stick_pivot';
  stickPivot.position.set(0, 0.82, 1.24);
  boomPivot.add(stickPivot);

  const stickPin = new THREE.Mesh(
    new THREE.CylinderGeometry(0.045, 0.045, 0.2, 14),
    materials.darkFrame
  );
  stickPin.rotation.z = Math.PI / 2;
  stickPivot.add(stickPin);

  const stickBeam = new THREE.Mesh(
    new THREE.BoxGeometry(0.12, 0.88, 0.16),
    materials.amberBody
  );
  stickBeam.position.set(0, -0.34, 0.04);
  stickBeam.rotation.x = -0.15;
  stickBeam.castShadow = true;
  stickPivot.add(stickBeam);

  // Pistón superior (pluma -> balancín)
  const stickAnchorBoom = new THREE.Object3D();
  stickAnchorBoom.position.set(0, 0.78, 0.62);
  boomPivot.add(stickAnchorBoom);

  const stickAnchorTop = new THREE.Object3D();
  stickAnchorTop.position.set(0, 0.2, -0.05);
  stickPivot.add(stickAnchorTop);

  const stickCyl = createHydraulicCylinder(0.46, 0.46, 0.03, 0.017);
  root.add(stickCyl.group);
  hydraulics.push({ cyl: stickCyl, anchorA: stickAnchorBoom, anchorB: stickAnchorTop });

  // =========================================================================
  // 5. BUCKET_PIVOT (Cucharón de aleación gris con 5 costillas y 5 dientes)
  // =========================================================================
  const bucketPivot = new THREE.Group();
  bucketPivot.name = 'bucket_pivot';
  bucketPivot.position.set(0, -0.76, 0.1);
  stickPivot.add(bucketPivot);

  const bucketShell = new THREE.Mesh(
    new THREE.CylinderGeometry(0.21, 0.21, 0.32, 16, 1, false, 0, Math.PI * 1.18),
    materials.alloyBucket
  );
  bucketShell.rotation.z = Math.PI / 2;
  bucketShell.rotation.x = 0.55;
  bucketShell.position.set(0, -0.08, 0.09);
  bucketShell.castShadow = true;
  bucketPivot.add(bucketShell);

  // Costillas traseras del cubo de aleación
  for (let r = 0; r < 5; r++) {
    const rib = new THREE.Mesh(
      new THREE.BoxGeometry(0.33, 0.018, 0.025),
      materials.greyMetal
    );
    rib.position.set(0, -0.04 - r * 0.032, -0.11);
    bucketPivot.add(rib);
  }

  // Placas laterales
  [-0.16, 0.16].forEach((sx) => {
    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(0.024, 0.32, 0.36),
      materials.greyMetal
    );
    plate.position.set(sx, -0.08, 0.09);
    plate.castShadow = true;
    bucketPivot.add(plate);
  });

  // 5 dientes forjados
  for (let t = -2; t <= 2; t++) {
    const tooth = new THREE.Mesh(
      new THREE.ConeGeometry(0.024, 0.11, 6),
      materials.alloyBucket
    );
    tooth.rotation.x = Math.PI / 2.2;
    tooth.position.set(t * 0.065, -0.24, 0.26);
    tooth.castShadow = true;
    bucketPivot.add(tooth);
  }

  // Pistón del cucharón
  const bucketAnchorStick = new THREE.Object3D();
  bucketAnchorStick.position.set(0, -0.12, 0.12);
  stickPivot.add(bucketAnchorStick);

  const bucketAnchorMount = new THREE.Object3D();
  bucketAnchorMount.position.set(0, 0.06, 0.18);
  bucketPivot.add(bucketAnchorMount);

  const bucketCyl = createHydraulicCylinder(0.38, 0.38, 0.024, 0.014);
  root.add(bucketCyl.group);
  hydraulics.push({ cyl: bucketCyl, anchorA: bucketAnchorStick, anchorB: bucketAnchorMount });

  // =========================================================================
  // 6. PULSO ACÚSTICO (Sonido #6)
  // =========================================================================
  const soundRingGeo = new THREE.RingGeometry(0.3, 0.38, 32);
  soundRingGeo.rotateX(-Math.PI / 2);
  const soundRingMat = new THREE.MeshBasicMaterial({
    color: 0xa855f7,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide
  });
  const soundRing = new THREE.Mesh(soundRingGeo, soundRingMat);
  soundRing.position.set(0, 1.25, 0);
  turretPivot.add(soundRing);

  return {
    root,
    nodes: {
      chassis,
      track_left: chassis.getObjectByName('track_left'),
      track_right: chassis.getObjectByName('track_right'),
      turret_pivot: turretPivot,
      cab,
      boom_pivot: boomPivot,
      stick_pivot: stickPivot,
      bucket_pivot: bucketPivot
    },
    materials,
    trackCleats,
    hydraulics,
    lights: {
      beaconMesh,
      beaconLight,
      cabSpotLight
    },
    soundRing: {
      mesh: soundRing,
      material: soundRingMat
    }
  };
}
