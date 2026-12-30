import { randomBytes } from "node:crypto";
import { argon2id, argon2Verify } from "hash-wasm";

export const ARGON2_MEMORY_KIB = 19456;
export const ARGON2_ITERATIONS = 2;
export const ARGON2_PARALLELISM = 1;
export const ARGON2_SALT_BYTES = 16;
export const ARGON2_HASH_BYTES = 32;
export const MIN_ADMIN_PASSWORD_LENGTH = 12;

export interface ParsedAdminHash {
  algorithm: "argon2id";
  memoryKiB: number;
  iterations: number;
  parallelism: number;
  encoded: string;
}

export function parseAdminPasswordHash(encoded: string): ParsedAdminHash | null {
  const match = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/.exec(encoded.trim());
  if (!match) return null;
  return {
    algorithm: "argon2id",
    memoryKiB: Number(match[1]),
    iterations: Number(match[2]),
    parallelism: Number(match[3]),
    encoded: encoded.trim(),
  };
}

export function adminPasswordNeedsRehash(encoded: string): boolean {
  const parsed = parseAdminPasswordHash(encoded);
  if (!parsed) return true;
  return (
    parsed.memoryKiB !== ARGON2_MEMORY_KIB ||
    parsed.iterations !== ARGON2_ITERATIONS ||
    parsed.parallelism !== ARGON2_PARALLELISM
  );
}

export async function hashAdminPassword(password: string): Promise<string> {
  const salt = randomBytes(ARGON2_SALT_BYTES);
  return argon2id({
    password,
    salt,
    iterations: ARGON2_ITERATIONS,
    parallelism: ARGON2_PARALLELISM,
    memorySize: ARGON2_MEMORY_KIB,
    hashLength: ARGON2_HASH_BYTES,
    outputType: "encoded",
  });
}

export async function verifyAdminPassword(password: string, encoded: string): Promise<boolean> {
  if (!password || !encoded) return false;
  try {
    return await argon2Verify({ password, hash: encoded });
  } catch {
    return false;
  }
}

export function validateNewAdminPassword(password: string, confirm: string): string | null {
  if (password !== confirm) return "Passwords do not match.";
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters.`;
  }
  return null;
}
