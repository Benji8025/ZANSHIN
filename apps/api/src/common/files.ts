import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const FILE_MIME = ['application/pdf', 'image/jpeg', 'image/png'] as const;

/** Archivo subido en JSON (base64). El tipo declarado se comprueba contra el contenido. */
export const uploadSchema = z.object({
  filename: z.string().trim().min(1).max(200),
  mimeType: z.enum(FILE_MIME),
  dataBase64: z.string().min(4).max(Math.ceil(MAX_FILE_BYTES / 3) * 4 + 4),
});

/** Firma de los primeros bytes de cada tipo permitido. */
export const MAGIC: Record<string, (b: Buffer) => boolean> = {
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
};

/** Decodifica y valida un archivo; devuelve los bytes y un nombre seguro. */
export function decodeUpload(input: z.infer<typeof uploadSchema>, maxBytes = MAX_FILE_BYTES) {
  const data = Buffer.from(input.dataBase64, 'base64');
  if (!data.length || data.length > maxBytes) {
    throw new BadRequestException(`El archivo debe pesar como máximo ${Math.round(maxBytes / 1024 / 1024) || 1} MB`);
  }
  if (!MAGIC[input.mimeType](data)) throw new BadRequestException('El contenido del archivo no corresponde a un PDF, JPG o PNG');
  return { data, filename: input.filename.replace(/[\\/\u0000-\u001f]/g, '_') };
}
