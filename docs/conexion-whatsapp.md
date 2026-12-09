# Conectar WhatsApp y correo (recordatorios automáticos)

El sistema ya está listo: hoy corre en **modo simulado** (`MESSAGING_DRIVER=simulado`), así que arma los recordatorios y los
muestra en Recordatorios, pero no envía nada. Cuando la clínica tenga lo de abajo, se cambian las variables del servidor y
se activa en Configuración → Mensajes. No hay que tocar código.

## Lo que necesita la clínica (una sola vez)

### 1. Cuenta de Meta y número
- [ ] Una cuenta de **Meta Business** (business.facebook.com) a nombre de la persona moral, de preferencia **verificada**
      (sin verificar, Meta limita cuántas conversaciones nuevas se abren al día).
- [ ] Un **número de teléfono exclusivo** para la API. Ese número **no puede estar usado** en la app de WhatsApp ni en
      WhatsApp Business del celular; si lo está, hay que borrarlo de ahí primero. Puede ser una línea fija que reciba SMS o llamada.
- [ ] En developers.facebook.com, una **app** de tipo «Negocios» con el producto **WhatsApp** agregado y el número dado de alta.
- [ ] Un **método de pago** en la cuenta de WhatsApp: Meta cobra por mensaje de plantilla de «Utilidad» (centavos de dólar; revisar la tarifa vigente para México).
- [ ] El **nombre para mostrar** aprobado (el nombre de la clínica).

### 2. Token permanente
- [ ] En Meta Business → Configuración → Usuarios del sistema: crear un **usuario del sistema** (administrador),
      asignarle la app y la cuenta de WhatsApp, y generar un **token sin vencimiento** con los permisos
      `whatsapp_business_messaging` y `whatsapp_business_management`.
- [ ] Anotar el **Phone number ID** (no es el número de teléfono; aparece en WhatsApp → Configuración de la API).
- [ ] Anotar el **App secret** (Configuración de la app → Básica).

### 3. Plantilla del recordatorio
Crear en WhatsApp Manager → Plantillas:
- **Nombre:** `recordatorio_cita` · **Categoría:** Utilidad · **Idioma:** Español (México) `es_MX`
- **Cuerpo** (7 parámetros, en este orden):
  > Hola {{1}}, te recordamos la cita de {{2}} con {{3}} el {{4}} a las {{5}} ({{6}}) en {{7}}.
  1 destinatario · 2 paciente · 3 profesional · 4 fecha · 5 hora · 6 modalidad · 7 clínica
- **Botones**, en este orden:
  1. Respuesta rápida «Confirmo»
  2. Respuesta rápida «No podré asistir»
  3. Botón de URL dinámica: `https://<dominio-de-la-clínica>/confirmar/{{1}}`
- Esperar la aprobación de Meta (de minutos a un día). Si cambia el nombre o el idioma, se ajustan `WHATSAPP_TEMPLATE` y `WHATSAPP_TEMPLATE_LANG`.

### 4. Correo (Brevo, gratis hasta 300 al día)
- [ ] Cuenta en brevo.com, **remitente verificado** (de preferencia un correo del dominio de la clínica, con SPF y DKIM en el DNS).
- [ ] Una **API key** (SMTP & API → API Keys).

### 5. Dominio con HTTPS
- [ ] El sistema publicado en un dominio con certificado (el webhook de Meta y el enlace de confirmación lo requieren).

## Lo que configuro yo en el servidor

Variables de entorno de la API (el token y los secretos **nunca** van en el repositorio):

```
MESSAGING_DRIVER=real
WHATSAPP_PHONE_NUMBER_ID=<Phone number ID>
WHATSAPP_TOKEN=<token permanente del usuario del sistema>
WHATSAPP_APP_SECRET=<App secret>
WHATSAPP_VERIFY_TOKEN=<texto aleatorio que inventamos para el alta del webhook>
WHATSAPP_TEMPLATE=recordatorio_cita
WHATSAPP_TEMPLATE_LANG=es_MX
BREVO_API_KEY=<API key de Brevo>
EMAIL_FROM=<remitente verificado>
EMAIL_FROM_NAME=<nombre de la clínica>
WEB_ORIGIN=https://<dominio-de-la-clínica>
```

Después, en developers.facebook.com → WhatsApp → Configuración → **Webhook**:
- URL de devolución de llamada: `https://<api>/webhooks/whatsapp`
- Token de verificación: el mismo `WHATSAPP_VERIFY_TOKEN`
- Suscribirse al campo **messages** (trae entregado, leído y los botones).

## Prueba antes de activarlo para todos
1. Reiniciar la API y revisar en Configuración → Mensajes que diga «real» y los canales WhatsApp y Correo disponibles.
2. Crear una cita de prueba con **un celular del equipo** como paciente, en las siguientes horas.
3. Configuración → Mensajes → «Revisar y enviar ahora».
4. Comprobar: llega el WhatsApp; «Confirmo» marca la cita como confirmada; «No podré asistir» la cancela y avisa;
   en Recordatorios aparecen «Entregado» y «Leído»; el enlace abre la página de confirmación.
5. Repetir con correo (un paciente de prueba con canal preferido «correo»).
6. Activar los recordatorios automáticos y elegir cuántas horas antes salen.

## Si algo falla
- **«Plantilla no encontrada» o error 132001:** el nombre o el idioma no coinciden con la plantilla aprobada.
- **Error 131030 (número no permitido):** la app sigue en modo de desarrollo; hay que pasarla a «Activa» o agregar el número a la lista de prueba.
- **Webhook sin eventos:** revisar que el campo `messages` esté suscrito y que la firma use el App secret correcto (el sistema rechaza firmas inválidas).
- Cada fallo se reintenta a los 10 y 20 minutos; a la tercera queda «Falló» y Recepción recibe un aviso para llamar.
