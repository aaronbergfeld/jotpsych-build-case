import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * App-level encryption for patient display fields (AES-256-GCM). The database only sees
 * ciphertext; the blind index holds only keyed gram hashes. Production would use a KMS
 * with envelope encryption and key rotation; here the key comes from PATIENT_DATA_KEY.
 */

const DEV_FALLBACK = "dev-only-patient-data-key-not-for-production";

function key(): Buffer {
  return createHash("sha256").update(process.env.PATIENT_DATA_KEY ?? DEV_FALLBACK).digest();
}

export function encryptJson(value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [iv, ct, cipher.getAuthTag()].map((b) => b.toString("base64url")).join(".");
}

export function decryptJson<T>(payload: string): T {
  const [iv, ct, tag] = payload.split(".").map((s) => Buffer.from(s, "base64url"));
  const decipher = createDecipheriv("aes-256-gcm", key(), iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8")) as T;
}
