/** Size-bounded LRU cache: evicts least recently used entries until under `maxBytes`. */
export class ByteLru<V> {
  private map = new Map<string, { value: V; size: number }>()
  private bytes = 0

  constructor(private maxBytes: number) {}

  get(key: string): V | undefined {
    const e = this.map.get(key)
    if (!e) return undefined
    this.map.delete(key)
    this.map.set(key, e)
    return e.value
  }

  has(key: string): boolean {
    return this.map.has(key)
  }

  set(key: string, value: V, size: number): void {
    this.delete(key)
    if (size > this.maxBytes) return
    this.map.set(key, { value, size })
    this.bytes += size
    for (const [k, e] of this.map) {
      if (this.bytes <= this.maxBytes) break
      this.map.delete(k)
      this.bytes -= e.size
    }
  }

  delete(key: string): void {
    const e = this.map.get(key)
    if (e) {
      this.bytes -= e.size
      this.map.delete(key)
    }
  }

  /** Iterate without touching recency. */
  *entries(): IterableIterator<[string, V]> {
    for (const [k, e] of this.map) yield [k, e.value]
  }

  clear(): void {
    this.map.clear()
    this.bytes = 0
  }

  get size(): number {
    return this.bytes
  }
  get count(): number {
    return this.map.size
  }
}
