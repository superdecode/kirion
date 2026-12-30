-- Reversa de la migracion 136. Se pierde el detalle de lo descontado (queda en va_order_events).
ALTER TABLE va_orders
  DROP COLUMN IF EXISTS completado_tipo,
  DROP COLUMN IF EXISTS cajas_descontadas,
  DROP COLUMN IF EXISTS sku_descontadas;
