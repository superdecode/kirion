-- Migration 136: completado total o parcial en Valor Anadido.
-- Al completar una orden con cajas aun en rastreo se decide si cuenta completa o parcial; lo descontado
-- no suma en productividad. Aditiva: solo agrega columnas. NULL = nunca se pregunto (cuenta completa).
-- Aplicar ANTES de publicar el backend:
-- MIGRATION_FILES=136_valor_anadido_completado_parcial.sql npm run db:migrate
-- Reversa: backend/migrations/down/136_valor_anadido_completado_parcial.down.sql
-- Si la tabla esta ocupada falla en 5 s en vez de detener la operacion; se puede repetir.
SET LOCAL lock_timeout = '5s';
ALTER TABLE va_orders
  ADD COLUMN IF NOT EXISTS completado_tipo   TEXT CHECK (completado_tipo IN ('total', 'parcial')),
  ADD COLUMN IF NOT EXISTS cajas_descontadas INTEGER NOT NULL DEFAULT 0 CHECK (cajas_descontadas >= 0),
  ADD COLUMN IF NOT EXISTS sku_descontadas   INTEGER NOT NULL DEFAULT 0 CHECK (sku_descontadas >= 0);
