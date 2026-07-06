import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // recommended nonce size for GCM
const KEY_LENGTH = 32; // 256 bits

/**
 * App-level replacement for the old Fernet-based EncryptManager.
 *
 * Stored format is a single string: `<iv>.<authTag>.<ciphertext>`, each
 * segment base64-encoded, so it fits in one text column without any extra
 * schema. Keeping this behind an injectable service (rather than scattering
 * crypto calls in repositories) means the algorithm can change later without
 * touching callers.
 *
 * Key is decoded in the constructor rather than `onModuleInit` — see the
 * same note on `SupabaseService` for why: Nest only guarantees constructor
 * (DI) ordering across modules, not lifecycle-hook ordering.
 */
@Injectable()
export class CryptoService {
  private readonly logger = new Logger(CryptoService.name);
  private readonly key: Buffer;

  constructor(private readonly config: ConfigService) {
    const raw = this.config.get<string>('ENC_KEY');
    if (!raw) {
      throw new Error('ENC_KEY is not set');
    }

    const key = Buffer.from(raw, 'base64');
    if (key.length !== KEY_LENGTH) {
      throw new Error(
        `ENC_KEY must decode to ${KEY_LENGTH} bytes (got ${key.length}). ` +
          `Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`,
      );
    }
    this.key = key;
    this.logger.log('CryptoService initialized');
  }

  encrypt(plainText: string): string {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, this.key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(plainText, 'utf8'),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();

    return [
      iv.toString('base64'),
      authTag.toString('base64'),
      ciphertext.toString('base64'),
    ].join('.');
  }

  decrypt(blob: string): string {
    const parts = blob.split('.');
    if (parts.length !== 3) {
      throw new Error('Malformed encrypted payload (expected iv.tag.data)');
    }
    const [ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, 'base64');
    const authTag = Buffer.from(tagB64, 'base64');
    const ciphertext = Buffer.from(dataB64, 'base64');

    const decipher = createDecipheriv(ALGORITHM, this.key, iv);
    decipher.setAuthTag(authTag);
    const plain = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return plain.toString('utf8');
  }
}
