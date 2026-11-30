# Checklist manual: capa de datos offline

Rama `feat/offline-data-layer`. Probar en Chrome con la app cargada online y sesion iniciada.

## Preparacion
1. Abrir la app online. Pulsar "Preparar turno offline" en el banner y esperar el aviso de exito.
2. Confirmar que el chip de meta muestra la hora de preparacion (valida 24 h).
3. DevTools, pestana Network, poner "Offline". Recargar la pagina: la app debe cargar desde el service worker (cache `kirion-v21`).
4. Verificar que el banner rojo "sin conexion" aparece y que no hay recarga ni desregistro del SW.

## DropScan
1. Abrir DropScan, elegir operador e ingresar el PIN (solo contra el snapshot local).
2. Probar PIN incorrecto 5 veces: debe bloquear 5 minutos.
3. Iniciar sesion de escaneo (id temporal `offline-*`) y escanear 5 guias con peso.
4. Recargar sin conexion: la sesion y los escaneos siguen en cola (conocido: la pestana offline puede no restaurarse).

## Surtido
1. Abrir una OBC que estaba en cache (lista y detalle).
2. Escanear cajas; los motivos de entrada manual deben cargar desde cache.

## Despacho
1. Crear un folio por_destino offline (id `OFF-...`) y escanear.
2. Intentar cerrar, cancelar o agregar orden en el folio temporal: debe mostrar aviso, sin llamar a la API.
3. Un folio por_orden offline no se puede escanear hasta sincronizar (esperado).

## Red inestable
1. Con DevTools en "No throttling", bloquear `/api/*` (Request blocking) y provocar 3 fallos seguidos: el banner pasa a offline con motivo `unstable`.
2. Quitar el bloqueo: en menos de 10 s la app vuelve a online sola y sincroniza.

## Sincronizacion
1. Quitar "Offline". El banner debe sincronizar solo.
2. Confirmar que los conteos coinciden en el historial de DropScan, Surtido y Despacho.
3. Confirmar que no quedan sesiones DropScan vacias ni folios duplicados.
4. Revisar que el folio creado offline se renombro al numero real y su pestana en Validar apunta al id real.
