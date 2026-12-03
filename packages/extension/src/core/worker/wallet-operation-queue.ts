export class WalletOperationQueue {
  private readonly operations = new Map<string, Promise<void>>()
  private readonly lifecycleOperations = new Map<string, Promise<void>>()

  walletIds(): IterableIterator<string> {
    return this.operations.keys()
  }

  clear(): void {
    this.operations.clear()
  }

  run<T>(walletId: string, operation: () => Promise<T>): Promise<T> {
    return this.enqueue(walletId, operation, false)
  }

  runLifecycle<T>(walletId: string, operation: () => Promise<T>): Promise<T> {
    return this.enqueue(walletId, operation, true)
  }

  private async enqueue<T>(
    walletId: string,
    operation: () => Promise<T>,
    lifecycle: boolean
  ): Promise<T> {
    const previous = this.operations.get(walletId) ?? Promise.resolve()
    const result = previous.then(operation)
    const tail = result.then(
      () => {},
      () => {}
    )
    this.operations.set(walletId, tail)
    if (lifecycle) this.lifecycleOperations.set(walletId, tail)

    try {
      return await result
    } finally {
      if (this.operations.get(walletId) === tail) this.operations.delete(walletId)
      if (this.lifecycleOperations.get(walletId) === tail) this.lifecycleOperations.delete(walletId)
    }
  }

  async runWithWalletIdentity<T>(walletId: string, operation: () => T): Promise<T> {
    let pending = this.lifecycleOperations.get(walletId)
    while (pending) {
      await pending
      pending = this.lifecycleOperations.get(walletId)
    }
    return operation()
  }
}
