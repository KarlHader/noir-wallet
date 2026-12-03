export function getRecoveryDelayMs(attempt: number): number {
  if (!Number.isSafeInteger(attempt) || attempt < 0) {
    throw new Error('Invalid Portfolio recovery attempt')
  }
  return Math.min(1_000 * 2 ** attempt, 30_000)
}

export class VisibleRecovery {
  private generation = 0
  private attempt = 0
  private timer?: ReturnType<typeof setTimeout>
  private running = false

  constructor(
    private readonly retry: () => Promise<boolean>,
    private readonly delay = getRecoveryDelayMs
  ) {}

  schedule(): void {
    if (this.timer || this.running) return
    const generation = this.generation
    this.timer = setTimeout(async () => {
      this.timer = undefined
      this.running = true
      const retry = await this.retry().catch(() => false)
      if (this.generation !== generation) return
      this.running = false
      if (retry) {
        this.attempt++
        this.schedule()
      } else this.attempt = 0
    }, this.delay(this.attempt))
  }

  reset(): void {
    this.generation++
    this.attempt = 0
    this.running = false
    clearTimeout(this.timer)
    this.timer = undefined
  }
}
