import { z } from 'zod';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida (AAAA-MM-DD)');

export const rateSchema = z.object({
  userId: z.uuid(),
  pct: z.coerce.number().min(0, 'Entre 0 y 100').max(100, 'Entre 0 y 100').multipleOf(0.01),
  validFrom: date,
  note: z.string().trim().max(300).optional(),
});

export const feeSettingsSchema = z.object({ includeNoShows: z.boolean() });

export const reportSchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mes inválido (AAAA-MM)'),
  userId: z.uuid().optional(),
});
