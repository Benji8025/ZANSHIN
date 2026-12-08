// Crea la clínica y el primer usuario de Dirección con contraseña temporal.
// Uso: node scripts/seed.mjs --clinic "Clínica X" --email director@x.mx --name "Nombre"
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import argon2 from 'argon2';
import pg from 'pg';

export async function seed({ url = process.env.DATABASE_OWNER_URL, clinic, email, name, password }) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN');
    const { rows: [c] } = await client.query(
      'INSERT INTO clinics(name) VALUES ($1) RETURNING id', [clinic]);
    // El contexto permite que los triggers de auditoría registren la clínica.
    await client.query("SELECT set_config('app.clinic_id', $1, true)", [c.id]);
    const { rows: [u] } = await client.query(
      'INSERT INTO users(clinic_id, email, full_name) VALUES ($1,$2,$3) RETURNING id',
      [c.id, email, name]);
    await client.query("INSERT INTO user_roles(user_id, role, clinic_id) VALUES ($1,'DIRECCION',$2)", [u.id, c.id]);
    await client.query('SELECT default_message_templates($1)', [c.id]);
    await client.query('SELECT default_document_templates($1)', [c.id]);
    const temp = password ?? randomBytes(12).toString('base64url');
    await client.query(
      'INSERT INTO auth.credentials(user_id, password_hash, must_change) VALUES ($1,$2,$3)',
      [u.id, await argon2.hash(temp, { type: argon2.argon2id }), !password]);
    await client.query('COMMIT');
    return { clinicId: c.id, userId: u.id, password: temp };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({ allowPositionals: true, options: {
    clinic: { type: 'string' }, email: { type: 'string' }, name: { type: 'string' } } });
  if (!values.clinic || !values.email || !values.name) {
    console.error('Uso: --clinic "Nombre" --email correo --name "Nombre completo"');
    process.exit(1);
  }
  seed(values).then(r => {
    console.log(`Clínica creada: ${r.clinicId}`);
    console.log(`Usuario de Dirección: ${values.email}`);
    console.log(`Contraseña temporal (cámbiala al entrar): ${r.password}`);
  }).catch(e => { console.error(e.message); process.exit(1); });
}
