import { existsSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, resolve, sep } from "node:path";
import { SeqLoomError } from "../core/errors.ts";

export interface SandboxConfig {
  readonly allowRead: readonly string[];
  readonly allowWrite: readonly string[];
}

function isWithinRoot(candidateRealPath: string, rootRealPath: string): boolean {
  if (candidateRealPath === rootRealPath) return true;
  const prefix = rootRealPath.endsWith(sep) ? rootRealPath : `${rootRealPath}${sep}`;
  return candidateRealPath.startsWith(prefix);
}

/**
 * Strict realpath-based directory sandbox for MCP/CLI agents.
 * Blocks `..` traversal, symlink escapes, and never reveals existence of out-of-sandbox paths.
 */
export class DirectorySandbox {
  readonly #readRoots: readonly string[];
  readonly #writeRoots: readonly string[];

  constructor(config: SandboxConfig) {
    this.#readRoots = config.allowRead.map((p) => {
      const abs = resolve(p);
      if (!existsSync(abs)) {
        throw new SeqLoomError("INVALID_ARGUMENT", `Allowed read directory does not exist: ${p}`);
      }
      return realpathSync(abs);
    });
    this.#writeRoots = config.allowWrite.map((p) => {
      const abs = resolve(p);
      if (!existsSync(abs)) {
        throw new SeqLoomError("INVALID_ARGUMENT", `Allowed write directory does not exist: ${p}`);
      }
      return realpathSync(abs);
    });
  }

  get readRoots(): readonly string[] {
    return this.#readRoots;
  }

  get writeRoots(): readonly string[] {
    return this.#writeRoots;
  }

  /**
   * Resolves a readable file path inside `allowRead`.
   * Returns identical `ACCESS_DENIED` whether the file is outside roots or does not exist.
   */
  resolveReadPath(rawPath: string): string {
    if (!rawPath || typeof rawPath !== "string" || rawPath.includes("\0")) {
      throw new SeqLoomError("ACCESS_DENIED", "Access denied: invalid read path");
    }
    if (this.#readRoots.length === 0) {
      throw new SeqLoomError("ACCESS_DENIED", "Access denied: no readable directories configured");
    }
    const candidate = resolve(rawPath);
    let real: string;
    try {
      real = realpathSync(candidate);
    } catch {
      // Do not leak whether a path outside allowed roots exists
      throw new SeqLoomError("ACCESS_DENIED", "Access denied or file unreadable within allowed directories");
    }
    if (!this.#readRoots.some((root) => isWithinRoot(real, root))) {
      throw new SeqLoomError("ACCESS_DENIED", "Access denied or file unreadable within allowed directories");
    }
    const stat = lstatSync(real);
    if (!stat.isFile()) {
      throw new SeqLoomError("ACCESS_DENIED", "Access denied: target is not a regular file");
    }
    return real;
  }

  /**
   * Resolves a writable file path inside `allowWrite`.
   * Validates parent directory realpath and existing symlink targets; refuses overwrite unless `overwrite === true`.
   */
  resolveWritePath(rawPath: string, overwrite = false): string {
    if (!rawPath || typeof rawPath !== "string" || rawPath.includes("\0")) {
      throw new SeqLoomError("ACCESS_DENIED", "Access denied: invalid write path");
    }
    if (this.#writeRoots.length === 0) {
      throw new SeqLoomError("ACCESS_DENIED", "Access denied: no writable directories configured");
    }
    const candidate = resolve(rawPath);
    const parent = dirname(candidate);
    const name = basename(candidate);
    if (!name || name === "." || name === "..") {
      throw new SeqLoomError("ACCESS_DENIED", "Access denied: invalid output filename");
    }

    let realParent: string;
    try {
      realParent = realpathSync(parent);
    } catch {
      throw new SeqLoomError("ACCESS_DENIED", "Access denied: output parent directory is not permitted");
    }
    if (!this.#writeRoots.some((root) => isWithinRoot(realParent, root))) {
      throw new SeqLoomError("ACCESS_DENIED", "Access denied: output path is outside allowed write directories");
    }

    const finalPath = resolve(realParent, name);
    if (existsSync(finalPath)) {
      // Check symlink target does not escape writeRoots
      let realTarget: string;
      try {
        realTarget = realpathSync(finalPath);
      } catch {
        throw new SeqLoomError("ACCESS_DENIED", "Access denied: cannot verify existing output path");
      }
      if (!this.#writeRoots.some((root) => isWithinRoot(realTarget, root))) {
        throw new SeqLoomError("ACCESS_DENIED", "Access denied: output symlink escapes allowed write directories");
      }
      if (!overwrite) {
        throw new SeqLoomError(
          "ACCESS_DENIED",
          "Output file already exists; set overwrite=true to replace it",
        );
      }
    }
    return finalPath;
  }
}
