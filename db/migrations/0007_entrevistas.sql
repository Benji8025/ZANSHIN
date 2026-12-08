-- Fase 4 (complemento): entrevistas iniciales como tipos de nota clínica.
-- Comparten las reglas de las notas: borrador privado, firma inmutable (D1), adendas y compartición (D4).
ALTER TYPE note_kind ADD VALUE IF NOT EXISTS 'ENTREVISTA_PSICOLOGICA';
ALTER TYPE note_kind ADD VALUE IF NOT EXISTS 'ENTREVISTA_PSIQUIATRICA';
