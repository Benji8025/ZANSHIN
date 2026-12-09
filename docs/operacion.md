# Operación: respaldos y recuperación

Todo lo de la clínica vive en PostgreSQL: expedientes, notas cifradas, archivos de estudios (cifrados, como `bytea`), firmas, facturas y la bitácora encadenada. Por eso un respaldo de la base es un respaldo completo… **siempre que también se conserve la llave maestra** (`MASTER_KEY_V1`): sin ella, las notas, CURP, archivos y secretos MFA del respaldo no se pueden leer.

## 1. Qué se respalda y cómo

| Qué | Cómo | Cuándo |
|-----|------|--------|
| Base de datos completa | `ops/backup/backup.sh`: `pg_dump` → cifrado con [age](https://age-encryption.org) → `/var/backups/clinica` → copia externa con `rclone` | Diario, 02:15 (`clinica-backup.timer`) |
| Prueba de restauración | `ops/backup/restore-test.sh`: restaura en una base temporal y verifica | Semanal, domingo 04:30 (`clinica-restore-test.timer`) |
| Llave maestra y llaves de respaldo | Fuera del servidor, en papel o USB en caja fuerte (ver §2) | Una vez y en cada rotación |

- El respaldo **nunca existe en claro en disco**: el volcado pasa directo al cifrado.
- Cada respaldo lleva un manifiesto (`.json`) con sha256, última migración y conteos.
- **Retención local:** 14 días, más el del día 1 de cada mes durante 12 meses. En el almacenamiento externo, configura la misma regla de ciclo de vida, o una más larga.
- **Pérdida máxima de datos (RPO):** hasta 24 horas. Si la clínica necesita menos, el siguiente paso es el archivado continuo de WAL (pgBackRest); se puede agregar sin cambiar la aplicación.

### Qué verifica la prueba de restauración

En un sistema recién instalado todavía no hay datos cifrados (nadie ha configurado su MFA ni capturado una CURP): la prueba lo indica como aviso y no como falla, y comprueba la llave maestra en cuanto existan.


1. El archivo no cambió (sha256 del manifiesto) y se descifra con la llave del servidor.
2. `pg_restore` termina sin errores en una base temporal.
3. Tiene la última migración y al menos los registros que reportó al crearse (pacientes, citas, bitácora, archivos).
4. La **bitácora encadenada** está íntegra en cada clínica (`audit.verify_chain`).
5. Con `MASTER_KEY_V1`: la llave maestra descifra datos reales (secreto MFA, CURP y un archivo de estudio comparado con su sha256).

Siempre borra la base temporal. Si algo falla, `clinica-alerta@` manda por correo las últimas líneas del registro a `ALERT_EMAIL`.

Se probó en desarrollo con éxito. También se comprobó que falla, como debe, con la llave maestra equivocada, con el archivo alterado y con una llave age ajena.

## 2. Llaves: quién guarda qué

| Llave | Para qué | Dónde vive |
|-------|----------|-----------|
| `MASTER_KEY_V1` | Cifra los datos sensibles dentro de la base | En el servidor (`deploy/.env.prod`, permisos 600) **y** una copia impresa o en USB en la caja fuerte de Dirección |
| Llave age **del servidor** | Que la prueba semanal pueda descifrar | Solo en el servidor (`/etc/clinica/backup-servidor.key`, root, 600) |
| Llave age **de Dirección** | Recuperar todo si se pierde el servidor | **Nunca** en el servidor: papel o USB en caja fuerte, y una segunda copia en otro lugar |

Cada respaldo se cifra para **las dos** llaves age. Si se pierde el servidor, la llave de Dirección más la copia de `MASTER_KEY_V1` bastan para recuperar todo. El proveedor del almacenamiento externo solo ve archivos cifrados.

Para crear las llaves:

```bash
age-keygen -o backup-servidor.key
```

```bash
age-keygen -o backup-direccion.key
```

```bash
age-keygen -y backup-servidor.key > backup-recipients.txt
```

```bash
age-keygen -y backup-direccion.key >> backup-recipients.txt
```

Imprime `backup-direccion.key` y `MASTER_KEY_V1`, guarda el papel en la caja fuerte y borra el archivo de la computadora donde se generó.

## 3. Instalación en el servidor

1. **Usuario y carpeta:** usuario `clinica-backup` sin shell; `/var/backups/clinica` con permisos 700.
2. **Herramientas:** `age`, `rclone`, `postgresql-client` (misma versión mayor que el servidor) y `node` (solo para la comprobación de descifrado).
3. **Configuración:** copia `ops/backup/backup.env.example` → `/etc/clinica/backup.env` y `ops/backup/restore-test.env.example` → `/etc/clinica/restore-test.env`, ambos con permisos 600, y llénalos.
4. **Copia externa:** configura `rclone` para el Object Storage (otra región u otro proveedor) con una llave de **solo escritura** si el proveedor lo permite.
5. **Programación:**
   ```bash
   cp ops/systemd/clinica-*.service ops/systemd/clinica-*.timer /etc/systemd/system/
   ```
   ```bash
   systemctl daemon-reload
   ```
   ```bash
   systemctl enable --now clinica-backup.timer clinica-restore-test.timer
   ```
6. **Prueba inmediata:**
   ```bash
   systemctl start clinica-backup.service
   ```
   ```bash
   systemctl start clinica-restore-test.service
   ```
   ```bash
   journalctl -u clinica-restore-test -n 30
   ```

## 4. Recuperación ante desastre (servidor perdido)

1. Levanta un servidor nuevo con la [guía de despliegue](despliegue.md) y la **misma versión** de la aplicación (o una posterior: las migraciones avanzan solas).
2. Descarga el respaldo más reciente y su `.json` desde el almacenamiento externo:
   ```bash
   rclone copy respaldo:clinica-respaldos/ ./ --include "clinica-AAAAMMDD*"
   ```
3. Verifica la integridad:
   ```bash
   sha256sum clinica-*.dump.age
   ```
   Compara el resultado con el `sha256` del manifiesto.
4. Crea la base vacía y restaura con la llave de Dirección (desde la USB, sin copiarla al disco):
   ```bash
   age --decrypt --identity /media/usb/backup-direccion.key clinica-AAAAMMDDTHHMMSSZ.dump.age | pg_restore --no-owner --dbname "$DATABASE_OWNER_URL"
   ```
5. Corre las migraciones (crean el rol de la API y aplican lo que falte), y pon en `deploy/.env.prod` la **misma** `MASTER_KEY_V1` del papel.
6. Arranca la API y entra con un usuario de Dirección. Revisa la bitácora y abre una nota y un archivo cifrados.
7. Genera llaves age nuevas para el servidor nuevo (la de Dirección se conserva) y reactiva los temporizadores.

**Tiempo de recuperación esperado (RTO):** de 2 a 4 horas, contando la instalación del servidor. Practícalo al menos una vez al año en un servidor de prueba y anota cuánto tardó.
