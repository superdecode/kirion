-- Reversa de 131_valor_anadido.sql. Borra SOLO las tablas del modulo Valor Anadido
-- (y su historial). No toca pick_*, dispatch_* ni ninguna otra tabla.
-- Ejecutar a mano, y solo si se confirma que se puede perder el historial de etiquetado.
DROP TABLE IF EXISTS va_order_events;
DROP TABLE IF EXISTS va_orders;
DROP TABLE IF EXISTS va_team_members;
DROP TABLE IF EXISTS va_teams;
DROP TABLE IF EXISTS va_operadores;
DELETE FROM schema_migrations WHERE version = '131';
