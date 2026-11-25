/** Token-bucket chia sẻ toàn cục: mọi connection đều đi qua cùng một timeline tốc độ. */
export class RateLimiter {
  private bytesPerMs = 0;
  private nextSlot = 0;

  setRate(kbps: number): void {
    const value = Number.isFinite(kbps) && kbps > 0 ? kbps : 0;
    this.bytesPerMs = value === 0 ? 0 : (value * 1024) / 1000;
  }

  get limited(): boolean {
    return this.bytesPerMs > 0;
  }

  async take(bytes: number, signal?: AbortSignal): Promise<void> {
    if (this.bytesPerMs <= 0 || bytes <= 0) return;
    const now = Date.now();
    this.nextSlot = Math.max(this.nextSlot, now);
    const wait = this.nextSlot - now;
    this.nextSlot += bytes / this.bytesPerMs;
    if (wait > 0) await sleep(wait, signal);
  }

  reset(): void {
    this.nextSlot = 0;
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.min(ms, 5000));
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
