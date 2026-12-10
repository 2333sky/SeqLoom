/**
 * Pure, zero-dependency, synchronous & incremental FIPS 180-4 SHA-256 implementation.
 * Runs identically in Browser, Web Worker, and Node without async WebCrypto overhead
 * or buffering full streams in memory.
 */

const K = new Uint32Array(64);
const H_INIT = new Uint32Array(8);
{
  let count = 0;
  for (let n = 2; count < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) {
      if (n % d === 0) {
        prime = false;
        break;
      }
    }
    if (!prime) continue;
    if (count < 8) H_INIT[count] = Math.floor((Math.sqrt(n) % 1) * 0x100000000) >>> 0;
    K[count++] = Math.floor((Math.cbrt(n) % 1) * 0x100000000) >>> 0;
  }
}

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

export class Sha256 {
  readonly #h = new Uint32Array(H_INIT);
  readonly #buf = new Uint8Array(64);
  readonly #w = new Uint32Array(64);
  #bufLen = 0;
  #totalBytes = 0;
  #finished = false;

  update(data: Uint8Array): this {
    if (this.#finished) throw new Error("Sha256 already finalized");
    let offset = 0;
    const len = data.byteLength;
    this.#totalBytes += len;

    if (this.#bufLen > 0) {
      const take = Math.min(64 - this.#bufLen, len);
      this.#buf.set(data.subarray(0, take), this.#bufLen);
      this.#bufLen += take;
      offset += take;
      if (this.#bufLen === 64) {
        this.#compress(this.#buf, 0);
        this.#bufLen = 0;
      }
    }

    while (offset + 64 <= len) {
      this.#compress(data, offset);
      offset += 64;
    }

    if (offset < len) {
      this.#buf.set(data.subarray(offset), 0);
      this.#bufLen = len - offset;
    }
    return this;
  }

  updateString(text: string): this {
    return this.update(new TextEncoder().encode(text));
  }

  #compress(block: Uint8Array, off: number): void {
    const w = this.#w;
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      w[i] = ((block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = this.#h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + s0 + maj) >>> 0;
    }

    const add = [a, b, c, d, e, f, g, h];
    for (let i = 0; i < 8; i++) this.#h[i] = (this.#h[i] + add[i]) >>> 0;
  }

  digestHex(): string {
    if (!this.#finished) {
      this.#finished = true;
      const bitLenHi = Math.floor((this.#totalBytes * 8) / 0x100000000) >>> 0;
      const bitLenLo = (this.#totalBytes * 8) >>> 0;

      this.#buf[this.#bufLen++] = 0x80;
      if (this.#bufLen > 56) {
        this.#buf.fill(0, this.#bufLen, 64);
        this.#compress(this.#buf, 0);
        this.#bufLen = 0;
      }
      this.#buf.fill(0, this.#bufLen, 56);
      const view = new DataView(this.#buf.buffer);
      view.setUint32(56, bitLenHi, false);
      view.setUint32(60, bitLenLo, false);
      this.#compress(this.#buf, 0);
    }

    let hex = "";
    for (let i = 0; i < 8; i++) {
      hex += this.#h[i].toString(16).padStart(8, "0");
    }
    return hex;
  }
}

export function sha256Bytes(bytes: Uint8Array): string {
  return new Sha256().update(bytes).digestHex();
}

export function sha256String(text: string): string {
  return new Sha256().updateString(text).digestHex();
}
