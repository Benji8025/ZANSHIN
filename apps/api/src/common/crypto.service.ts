import { Inject, Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../config';

/**
 * Cifrado de campos sensibles con AES-256-GCM.
 * Formato: v1:<iv>:<tag>:<ciphertext> (base64). El prefijo de versión permite
 * rotar la llave maestra sin romper datos existentes.
 * `aad` (datos asociados) liga el texto cifrado a su dueño: si alguien copia
 * el valor a otra fila, ya no descifra.
 */
@Injectable()
export class CryptoService {
  private readonly keys: Record<string, Buffer>;
  private readonly active = 'v1';
  private readonly indexKey: Buffer;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.keys = { v1: Buffer.from(config.MASTER_KEY_V1, 'base64') };
    // Llave distinta (derivada) para índices ciegos: no sirve para descifrar.
    this.indexKey = Buffer.from(hkdfSync('sha256', this.keys.v1, Buffer.alloc(0), 'clinica:blind-index', 32));
  }

  /**
   * Índice ciego: HMAC determinístico de un valor normalizado. Permite buscar
   * por igualdad (p. ej. CURP) y detectar duplicados sin guardar el valor en claro.
   */
  blindIndex(value: string, purpose: string): Buffer {
    return createHmac('sha256', this.indexKey).update(`${purpose}:${value.trim().toUpperCase()}`).digest();
  }

  encrypt(plaintext: string, aad: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.keys[this.active], iv);
    cipher.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return [this.active, iv.toString('base64'), cipher.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
  }

  decrypt(payload: string, aad: string): string {
    const [version, iv, tag, ct] = payload.split(':');
    const key = this.keys[version];
    if (!key) throw new Error(`Llave de cifrado desconocida: ${version}`);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8');
  }

  /** Archivos binarios (resultados de estudios): `v1` + iv(12) + tag(16) + texto cifrado, para guardar como bytea. */
  encryptBuffer(data: Buffer, aad: string): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.keys[this.active], iv);
    cipher.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([Buffer.from(this.active), iv, cipher.getAuthTag(), ct]);
  }

  decryptBuffer(payload: Buffer, aad: string): Buffer {
    const key = this.keys[payload.subarray(0, 2).toString()];
    if (!key) throw new Error('Llave de cifrado desconocida');
    const decipher = createDecipheriv('aes-256-gcm', key, payload.subarray(2, 14));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(payload.subarray(14, 30));
    return Buffer.concat([decipher.update(payload.subarray(30)), decipher.final()]);
  }

  static newToken(): string {
    return randomBytes(32).toString('base64url');
  }

  static hashToken(token: string): Buffer {
    return createHash('sha256').update(token).digest();
  }
}
