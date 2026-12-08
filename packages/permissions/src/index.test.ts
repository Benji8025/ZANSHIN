import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasPermission, permissionsFor } from './index';

test('Recepción no tiene ningún permiso clínico', () => {
  const clinical = permissionsFor(['RECEPCION']).filter((p) =>
    /^(clinical|psychometrics|medical_studies|prescriptions|share)/.test(p));
  assert.deepEqual(clinical, []);
});

test('Psicología no emite recetas; Psiquiatría sí', () => {
  assert.equal(hasPermission(['PSICOLOGIA'], 'prescriptions:write'), false);
  assert.equal(hasPermission(['PSIQUIATRIA'], 'prescriptions:write'), true);
  // Dirección no receta (no es su función clínica), pero sí puede cancelar una receta emitida
  assert.equal(hasPermission(['DIRECCION'], 'prescriptions:write'), false);
  assert.equal(hasPermission(['DIRECCION'], 'prescriptions:cancel'), true);
});

test('solo Dirección aprueba comparticiones y ve auditoría', () => {
  for (const r of ['RECEPCION', 'PSICOLOGIA', 'PSIQUIATRIA']) {
    assert.equal(hasPermission([r], 'share:approve'), false);
    assert.equal(hasPermission([r], 'audit:read'), false);
  }
  assert.equal(hasPermission(['DIRECCION'], 'share:approve'), true);
});

test('roles múltiples suman permisos', () => {
  assert.equal(hasPermission(['PSICOLOGIA', 'DIRECCION'], 'users:manage'), true);
});
