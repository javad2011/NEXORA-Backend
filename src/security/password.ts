import argon2 from 'argon2';

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}

export interface PasswordHasherOptions {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
}

let dummyHash: string | null = null;

export function createPasswordHasher(options: PasswordHasherOptions): PasswordHasher {
  return {
    async hash(password) {
      return argon2.hash(password, {
        type: argon2.argon2id,
        memoryCost: options.memoryCost,
        timeCost: options.timeCost,
        parallelism: options.parallelism,
      });
    },
    async verify(hash, password) {
      try {
        return await argon2.verify(hash, password);
      } catch {
        return false;
      }
    },
  };
}

export async function verifyDummyPassword(hasher: PasswordHasher, password: string): Promise<void> {
  dummyHash ??= await hasher.hash('nexora-dummy-password-that-is-never-valid');
  await hasher.verify(dummyHash, password);
}
