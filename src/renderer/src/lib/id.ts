/** A short unique id for client-created objects (rules, etc.). */
export function randomId(): string {
  return (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`)
}
