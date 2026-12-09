-- Estados nuevos de factura para emitir desde el portal del SAT (ver 0013).
-- Van solos porque un valor nuevo de enum no puede usarse en la misma transacción que lo crea.
ALTER TYPE invoice_status ADD VALUE IF NOT EXISTS 'POR_EMITIR' BEFORE 'VIGENTE';   -- solicitud preparada, falta emitirla en el SAT
ALTER TYPE invoice_status ADD VALUE IF NOT EXISTS 'DESCARTADA';                    -- solicitud que no se emitió
