-- Migration 135: nota de la meta del dia (Productividad de Surtido).
-- La meta del dia es el total del equipo (ordenes y cajas a completar en el turno); la nota dice de que son
-- (p. ej. "Ordenes del 16-17 Diciembre"). Aditiva: solo agrega una columna.
-- Not applied automatically: MIGRATION_FILES=135_surtido_productividad_meta_nota.sql npm run db:migrate
ALTER TABLE prod_day_goals ADD COLUMN IF NOT EXISTS nota TEXT NULL;
