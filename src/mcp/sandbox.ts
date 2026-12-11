import { randomBytes } from "node:crypto";
import { constants as fsConstants, existsSync, linkSync, lstatSync, realpathSync, renameSync, unlinkSync } from "node:fs";
import { open, unlink, type FileHandle } from "node:fs/promises";
import { basename, dirname, resolve, sep } from "node:path";
import { SeqLoomError } from "../core/errors.ts";

export interface SandboxConfig {
  readonly allowRead: readonly string[];
  readonly allowWrite: readonly string[];
}

export interface SafeReadHandle {
  readonly handle: FileHandle;
  readonly realPath: string;
  readonly size: number;
  readonly mtimeMs: number;
}

function isWithinRoot(candidateRealPath: string, rootRealPath: string): boolean {
  if (candidateRealPath === rootRealPath) return true;
  const prefix = rootRealPath.endsWith(sep) ? rootRealPath : `${rootRealPath}${sep}`;
  return candidateRealPath.startsWith(prefix);
}

const O_NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;

/**
 * Application-level realpath + O_NOFOLLOW + atomic write directory sandbox for MCP/CLI agents.
 * Note: application-level directory restrictions complement (and do not replace) OS/container sandboxes.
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
   * Resolves a readable regular file path inside `allowRead`.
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
   * Opens a verified regular file descriptor inside `allowRead` with O_NOFOLLOW,
   * reducing TOCTOU risk between path resolution and stream reading.
   */
  async openSafeReadHandle(rawPath: string): Promise<SafeReadHandle> {
    const realPath = this.resolveReadPath(rawPath);
    let handle: FileHandle;
    try {
      handle = await open(realPath, fsConstants.O_RDONLY | O_NOFOLLOW);
    } catch {
      throw new SeqLoomError("ACCESS_DENIED", "Access denied or file unreadable within allowed directories");
    }
    try {
      const st = await handle.stat();
      if (!st.isFile()) {
        await handle.close();
        throw new SeqLoomError("ACCESS_DENIED", "Access denied: target is not a regular file");
      }
      return { handle, realPath, size: st.size, mtimeMs: st.mtimeMs };
    } catch (err) {
      await handle.close().catch(() => {});
      if (err instanceof SeqLoomError) throw err;
      throw new SeqLoomError("ACCESS_DENIED", "Access denied: failed to inspect opened file");
    }
  }

  /**
   * Resolves a writable target path inside `allowWrite` and validates parent directory realpath.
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
    try {
      const lst = lstatSync(finalPath);
      if (lst.isSymbolicLink()) {
        throw new SeqLoomError("ACCESS_DENIED", "Access denied: refusing to write through symbolic link");
      }
      if (!lst.isFile()) {
        throw new SeqLoomError("ACCESS_DENIED", "Access denied: output target is not a regular file");
      }
      if (!overwrite) {
        throw new SeqLoomError(
          "ACCESS_DENIED",
          "Output file already exists; set overwrite=true to replace it",
        );
      }
    } catch (err) {
      if (err instanceof SeqLoomError) throw err;
      // ENOENT is expected for new files
    }
    return finalPath;
  }

  /**
   * Atomic, symlink-safe file writer (v0.3 P0 #6):
   * Stages into an exclusive sibling temporary file, then atomically commits with
   * a hard link (no overwrite) or rename (overwrite). Cancellation before the
   * commit removes the staged file. Shared directories still require OS isolation.
   */
  async safeWriteFile(
    rawPath: string,
    data: Uint8Array | string,
    overwrite = false,
    signal?: AbortSignal,
  ): Promise<string> {
    const checkCancelled = () => { if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Output write cancelled"); };
    checkCancelled();
    const finalPath = this.resolveWritePath(rawPath, overwrite);
    const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    // Stage both exclusive and overwrite writes, so cancellation never exposes partial output.
    const parent = dirname(finalPath);
    const tmpPath = resolve(parent, `.seqloom-tmp-${randomBytes(12).toString("hex")}`);
    let fh: FileHandle | null = null;
    let staged = false;
    try {
      fh = await open(
        tmpPath,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | O_NOFOLLOW,
        0o644,
      );
      staged = true;
      checkCancelled();
      await fh.writeFile(bytes, { signal });
      await fh.close();
      fh = null;
      checkCancelled();

      // Re-verify target is not a symlink or directory right before atomic rename
      try {
        const lst = lstatSync(finalPath);
        if (lst.isSymbolicLink() || !lst.isFile()) {
          throw new SeqLoomError("ACCESS_DENIED", "Access denied: target is a symlink or non-regular file");
        }
      } catch (err) {
        if (err instanceof SeqLoomError) throw err;
      }

      checkCancelled();
      // No event-loop turn between the final cancellation check and the atomic commit.
      if (overwrite) renameSync(tmpPath, finalPath);
      else { linkSync(tmpPath, finalPath); try { unlinkSync(tmpPath); } catch { /* committed; cleanup is best effort */ } }
      return finalPath;
    } catch (err) {
      if (fh) await fh.close().catch(() => {});
      if (staged) await unlink(tmpPath).catch(() => {});
      if (signal?.aborted) throw new SeqLoomError("CANCELLED", "Output write cancelled");
      if (err instanceof SeqLoomError) throw err;
      throw new SeqLoomError(
        "ACCESS_DENIED",
        `Failed atomic output write: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
