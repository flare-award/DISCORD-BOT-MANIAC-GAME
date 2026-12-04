/**
 * Однозарядный таймер с защитой от повторного срабатывания.
 *
 * Гарантии:
 *  - schedule() всегда отменяет предыдущий таймер (нет двойных запусков);
 *  - cancel() гарантирует, что callback не выполнится;
 *  - счётчик поколений отсекает уже поставленные в очередь срабатывания
 *    после cancel/reschedule (защита от гонок event loop).
 */
export class SafeTimer {
  private handle: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;

  get isScheduled(): boolean {
    return this.handle !== null;
  }

  schedule(delayMs: number, callback: () => void): void {
    this.cancel();
    const generation = this.generation;
    this.handle = setTimeout(() => {
      // Срабатывание действительно только для текущего поколения.
      if (generation !== this.generation) return;
      this.handle = null;
      callback();
    }, Math.max(0, delayMs));
  }

  cancel(): void {
    this.generation += 1;
    if (this.handle !== null) {
      clearTimeout(this.handle);
      this.handle = null;
    }
  }
}
