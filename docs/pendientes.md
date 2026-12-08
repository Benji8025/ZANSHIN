# Pendientes por revisar

Puntos abiertos que **no** se deben dar por buenos todavía. En la aplicación aparecen con la marca violeta
**«⚑ Por revisar con el contador»**; en `arquitectura.md`, con ⚠️. Al resolver uno, cambia la configuración que indica,
quita su marca y bórralo de esta lista.

## ⚠️ Con el contador

| # | Tema | Qué hay que decidir | Qué usa hoy el sistema | Dónde se ajusta |
|---|------|---------------------|------------------------|-----------------|
| C1 | **IVA de cada servicio** | Si la psicoterapia y la consulta psiquiátrica que presta una **persona moral** van con IVA 16 % o exentas. La exención de servicios médicos (art. 15 fr. XIV LIVA) depende de quién presta el servicio y de la forma jurídica de la clínica. | IVA 16 % para todo | Configuración → Facturación → «Clave SAT e IVA por servicio» e «IVA por omisión» |
| C2 | **Claves SAT (c_ClaveProdServ)** | Qué clave de 8 dígitos lleva cada servicio (psicoterapia, consulta psiquiátrica, evaluación, paquetes, constancias). | La que se capture como «Clave SAT por omisión» | Configuración → Facturación |
| C3 | **Plazo de la factura global** | El plazo vigente para emitirla (la RMF cambia cada año). | 24 horas después del cierre del mes: el día 1 a las 23:59, hora de la clínica | `globalDeadline()` en `apps/api/src/invoicing/invoicing.service.ts` |
| C4 | **Periodicidad de la global** | Mensual, bimestral u otra, según el régimen de la clínica. | Mensual | Caja → Facturas → «Factura global del mes» |
| C5 | **Régimen y datos del emisor** | Confirmar régimen 601 (General de Ley), razón social exacta como en la constancia y C.P. de expedición en cuanto exista el RFC. | 601 | Configuración → Facturación → Emisor |
| C6 | **Anticipos y CFDI** | Si el anticipo del 50 % que se cobra al confirmar requiere un CFDI de anticipo y su aplicación, o si basta incluirlo en la factura de la sesión o en la global. | El anticipo es un pago normal: se factura como cualquier otro pago (o va a la global) | Facturación, cuando el contador lo indique |

## Con Dirección (no fiscales)

| # | Tema | Qué hay que decidir | Qué hace hoy el sistema |
|---|------|---------------------|-------------------------|
| A1 | Anticipo de una cita cancelada o no asistida | ¿Se reembolsa, se aplica a la multa o se conserva para la siguiente cita? | Queda como saldo a favor del paciente; Recepción decide caso por caso |
| A2 | PAC (Facturama u otro) | Solo si algún día se deja el portal del SAT: contratar el PAC y probar en su sandbox | Portal del SAT (`INVOICE_MODE=portal`) |
| A3 | WhatsApp | Conectar la cuenta de WhatsApp Business según [conexion-whatsapp.md](conexion-whatsapp.md) | Modo simulado hasta que Dirección avise |
