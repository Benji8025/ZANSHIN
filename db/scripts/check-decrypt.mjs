// Comprueba que MASTER_KEY_V1 descifra datos de la base restaurada (mismo formato que CryptoService).
import { createDecipheriv, createHash } from 'node:crypto';
import pg from 'pg';

const key = Buffer.from(process.env.MASTER_KEY_V1 ?? '', 'base64');
if (key.length !== 32) { console.error('    MASTER_KEY_V1 inválida'); process.exit(1); }
const decipher = (iv, tag, aad) => { const d = createDecipheriv('aes-256-gcm', key, iv); d.setAAD(Buffer.from(aad)); d.setAuthTag(tag); return d; };

const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
await c.connect();
let checked = 0;
try {
  const text = (payload, aad) => {
    const [, iv, tag, ct] = payload.split(':');
    const d = decipher(Buffer.from(iv, 'base64'), Buffer.from(tag, 'base64'), aad);
    return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]);
  };
  // Secreto MFA de un usuario: existe en cualquier instalación en uso.
  const { rows: [u] } = await c.query(`SELECT user_id AS id, mfa_secret_enc FROM auth.credentials WHERE mfa_secret_enc IS NOT NULL LIMIT 1`);
  if (u) { text(u.mfa_secret_enc, `mfa:${u.id}`); checked++; }
  const { rows: [p] } = await c.query(`SELECT id, curp_enc FROM patients WHERE curp_enc IS NOT NULL LIMIT 1`);
  if (p) {
    text(p.curp_enc, `curp:${p.id}`);
    checked++;
  }
  const { rows: [f] } = await c.query(`SELECT id, sha256, content_enc FROM study_files LIMIT 1`);
  if (f) {
    const b = f.content_enc;
    const d = decipher(b.subarray(2, 14), b.subarray(14, 30), `studyfile:${f.id}`);
    const plain = Buffer.concat([d.update(b.subarray(30)), d.final()]);
    if (createHash('sha256').update(plain).digest('hex') !== f.sha256) throw new Error('el archivo descifrado no coincide con su sha256');
    checked++;
  }
  if (!checked) {
    // Sistema recién instalado: nadie ha configurado su MFA ni hay CURP ni archivos. No es una falla,
    // pero tampoco una comprobación: se avisa con un código aparte (3) para no dar falsa confianza.
    console.log('    aún no hay datos cifrados con qué comprobar la llave (sistema recién instalado)');
    process.exitCode = 3;
  } else {
    console.log(`    (${checked} dato(s) cifrado(s) comprobado(s))`);
  }
} catch (e) {
  console.error(`    ${e.message}`);
  process.exit(1);
} finally { await c.end(); }
