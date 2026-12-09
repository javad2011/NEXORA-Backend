import argon2 from 'argon2';

export interface PasswordHasherOptions {
  memoryCost: number;
  timeCost: number;
  parallelism: number;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
  verifyAgainstDummy(password: string): Promise<void>;
}

export function createPasswordHasher(options: PasswordHasherOptions): PasswordHasher {
  const config = {
    type: argon2.argon2id,
    memoryCost: options.memoryCost,
    timeCost: options.timeCost,
    parallelism: options.parallelism,
  };
  let dummyHash: Promise<string> | undefined;

  return {
    hash(password) {
      return argon2.hash(password, config);
    },
    async verify(hash, password) {
      try {
        return await argon2.verify(hash, password);
      } catch {
        return false;
      }
    },
    async verifyAgainstDummy(password) {
      dummyHash ??= argon2.hash('nexora-timing-equalizer', config);
      try {
        await argon2.verify(await dummyHash, password);
      } catch {
        return;
      }
    },
  };
}
