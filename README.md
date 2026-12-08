# Control IoT & Gemelo Digital 3D — Excavadora 970 TOP

Plataforma web modular para operación remota, monitoreo en tiempo real, administración multiusuario y visualización mediante **Gemelo Digital 3D (Three.js)** conectada por **HTTPS REST** y **WebSocket (WSS)** a `vehiculo_iot_api`.

## Estructura del Proyecto

```text
Control_IoT/
├── index.html
├── README.md
├── .gitignore
├── assets/
│   ├── css/styles.css
│   ├── excavadora-hero.png
│   ├── favicon.svg
│   └── js/
│       ├── main.js
│       ├── config/api.config.js
│       ├── controllers/
│       │   ├── admin.controller.js
│       │   ├── command.dispatcher.js
│       │   ├── connectivity.monitor.js
│       │   ├── demo.controller.js
│       │   ├── input.arbitrator.js
│       │   ├── joystick.controller.js
│       │   └── monitoring.controller.js
│       ├── services/
│       │   ├── http.client.js
│       │   ├── iot.api.service.js
│       │   └── ws.client.js
│       ├── twin/
│       │   ├── digital.twin.controller.js
│       │   ├── twin-model.js
│       │   ├── twin-motion.js
│       │   └── twin-sync.js
│       ├── ui/ui.renderer.js
│       └── utils/validators.js
└── tests/
    ├── passive.integration.test.mjs
    └── twin.unit.test.mjs
```

## Capacidades Principales
- **Gemelo Digital 3D (`assets/js/twin/`):** Modelo articulado fiel a escala (`1 u = 0.05 m`) con cinemática diferencial de orugas, rotación de torre acotada a `310°` (`±155°`), pistones hidráulicos dinámicos, luces LED y baliza de seguridad.
- **Seguridad Operativa:** Modo `DEMO Local` predeterminado sin tráfico físico; modo `REAL` desarmado por defecto (requiere habilitación explícita con API y WSS en línea y se desarma ante desconexión).
- **Árbitro de Entradas (`input.arbitrator.js`):** Centraliza Joystick, Giroscopio, Voz (con confirmación explícita) y Gestos (umbral de confianza $\ge 80\%$), ejecutando `STOP` al cambiar de fuente.
- **Sincronización WSS (`twin-sync.js`):** Filtrado por vehículo, deduplicación de eventos, medición de latencia y etiquetado de pose estimada.

## Ejecución Local
```powershell
python -m http.server 8080
```
Abrir `http://localhost:8080` en el navegador.

## Pruebas
```powershell
node tests/twin.unit.test.mjs
node tests/passive.integration.test.mjs
```
