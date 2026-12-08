-- Regla de Dirección: se cancela sin cuota con al menos 8 horas de aviso (antes, 24 por omisión).
-- Excepción: urgencia o emergencia, a valoración de Recepción y Dirección (keepDeposit al cancelar).
ALTER TABLE clinics ALTER COLUMN cancel_notice_hours SET DEFAULT 8;
UPDATE clinics SET cancel_notice_hours = 8 WHERE cancel_notice_hours = 24;
