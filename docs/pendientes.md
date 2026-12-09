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

## ⚠️ Con el asesor legal

| # | Tema | Qué hay que decidir | Qué usa hoy el sistema |
|---|------|---------------------|------------------------|
| L1 | **Plazos ARCO** | Confirmar contra la LFPDPPP vigente (2025) los 20 días hábiles para responder y 15 para hacer efectiva, y qué días son inhábiles. | 20 y 15 días hábiles, sin fines de semana ni descansos del art. 74 LFT |
| L2 | **Aviso de privacidad** | Texto definitivo (finalidades, transferencias a SAT, mensajería y videollamada, medio para ejercer ARCO). | Plantilla de consentimiento «Aviso de privacidad» editable en Configuración |
| L3 | **Supresión tras el bloqueo** | Procedimiento para suprimir un expediente bloqueado cuando pasa su fecha de conservación (NOM-004, 5 años). | Se registra la fecha (`retain_until`). Dirección ve la lista y un aviso al cumplirse el plazo (Derechos ARCO → «Expedientes bloqueados y su conservación»); la supresión aún no está automatizada |
| L4 | **Acceso a información clínica** | Cómo se entrega: resumen clínico (NOM-004) o copia de partes del expediente. | El informe de acceso cubre datos personales y remite a un resumen clínico del profesional |

## Con Dirección (no fiscales)

| # | Tema | Qué hay que decidir | Qué hace hoy el sistema |
|---|------|---------------------|-------------------------|
| A1 | PAC (Facturama u otro) | Solo si algún día se deja el portal del SAT: contratar el PAC y probar en su sandbox | Portal del SAT (`INVOICE_MODE=portal`) |
| A2 | WhatsApp | Conectar la cuenta de WhatsApp Business según [conexion-whatsapp.md](conexion-whatsapp.md) | Modo simulado hasta que Dirección avise |
