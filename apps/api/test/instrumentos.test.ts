// Calificación de los instrumentos: inversos, promedios, subescalas y bandas.
import { describe, expect, it } from 'vitest';
import { INSTRUMENTS, score } from '../src/evaluation/instruments';

const fill = (code: string, v: number) => INSTRUMENTS[code].items.map(() => v);

describe('instrumentos', () => {
  it('cada instrumento es coherente (reactivos, subescalas, bandas)', () => {
    for (const inst of Object.values(INSTRUMENTS)) {
      const n = inst.items.length;
      for (const sc of inst.subscales ?? []) expect(sc.items.every((i) => i >= 1 && i <= n), `${inst.code} ${sc.name}`).toBe(true);
      for (const r of inst.reverse ?? []) expect(r >= 1 && r <= n).toBe(true);
      if (inst.bands) expect(inst.bands.at(-1)!.max, inst.code).toBe(inst.maxScore);
      const lo = inst.items.map((it) => Math.min(...it.options.map((o) => o.value)));
      const hi = inst.items.map((it) => Math.max(...it.options.map((o) => o.value)));
      if (inst.hasTotal !== false) {
        expect(score(inst, lo).total, `${inst.code} mínimo`).toBeGreaterThanOrEqual(inst.minScore ?? 0);
        expect(score(inst, hi).total, `${inst.code} máximo`).toBeLessThanOrEqual(inst.maxScore);
      }
    }
    expect(Object.keys(INSTRUMENTS)).toEqual(['PHQ9', 'GAD7', 'AUDIT', 'AAQ2', 'CFQ7', 'AFQY8', 'SCSSF', 'DASS21', 'PSWQ', 'WSAS', 'PCL5']);
  });

  it('AAQ-II y CFQ: suma de 7 a 49', () => {
    expect(score(INSTRUMENTS.AAQ2, fill('AAQ2', 1))).toMatchObject({ total: 7, severity: 'Por debajo del punto de corte' });
    expect(score(INSTRUMENTS.AAQ2, [4, 4, 4, 4, 4, 4, 4])).toMatchObject({ total: 28, severity: 'Zona de corte clínico', tone: 'amber' });
    expect(score(INSTRUMENTS.CFQ7, fill('CFQ7', 5))).toMatchObject({ total: 35, severity: null });
  });

  it('SCS-SF: promedio con reactivos inversos', () => {
    expect(score(INSTRUMENTS.SCSSF, fill('SCSSF', 3))).toMatchObject({ total: 3, severity: 'Autocompasión moderada' });
    // Máxima autocompasión: 5 en los positivos y 1 en los negativos
    const best = [1, 5, 5, 1, 5, 5, 5, 1, 1, 5, 1, 1];
    const r = score(INSTRUMENTS.SCSSF, best);
    expect(r).toMatchObject({ total: 5, severity: 'Autocompasión alta', tone: 'green' });
    expect(r.subscales.find((s) => s.name.startsWith('Autojuicio'))!.score).toBe('10');
  });

  it('DASS-21: subescalas ×2 con sus bandas y alerta de desesperanza', () => {
    const r = score(INSTRUMENTS.DASS21, fill('DASS21', 1));
    expect(r.total).toBeNull();
    expect(r.subscales.map((s) => [s.name, s.score, s.severity])).toEqual([
      ['Depresión', '14', 'Moderada'], ['Ansiedad', '14', 'Moderada'], ['Estrés', '14', 'Normal']]);
    expect(r).toMatchObject({ severity: 'D: Moderada · A: Moderada · E: Normal', tone: 'amber', flags: [] });
    const a = fill('DASS21', 0); a[9] = 2;
    expect(score(INSTRUMENTS.DASS21, a).flags).toEqual(['DESESPERANZA']);
  });

  it('PSWQ invierte 5 reactivos; PCL-5 y WSAS suman', () => {
    expect(score(INSTRUMENTS.PSWQ, fill('PSWQ', 3)).total).toBe(48);
    expect(score(INSTRUMENTS.PSWQ, fill('PSWQ', 5))).toMatchObject({ total: 60, severity: 'Preocupación alta' });
    const p = score(INSTRUMENTS.PCL5, fill('PCL5', 2));
    expect(p).toMatchObject({ total: 40, tone: 'red' });
    expect(p.subscales.map((s) => s.score)).toEqual(['10', '4', '14', '12']);
    expect(score(INSTRUMENTS.WSAS, [2, 2, 2, 2, 2])).toMatchObject({ total: 10, severity: 'Deterioro funcional significativo' });
  });

  it('rechaza respuestas fuera de la escala', () => {
    expect(() => score(INSTRUMENTS.AAQ2, fill('AAQ2', 0))).toThrow(/inválida/);
    expect(() => score(INSTRUMENTS.SCSSF, [1, 2])).toThrow(/12 respuestas/);
  });
});
