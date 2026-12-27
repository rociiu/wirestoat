/** Ignore late results after a timeout, retry, or React unmount. */
export function startLoad<T>(load: () => Promise<T>, apply: (data: T) => void, fail: () => void) {
  let active = true
  const stop = () => {
    active = false
    clearTimeout(timer)
  }
  const reject = () => {
    if (!active) return
    stop()
    fail()
  }
  const timer = setTimeout(reject, 15000)
  void Promise.resolve().then(async () => {
    if (!active) return
    const data = await load()
    if (!active) return
    apply(data)
    stop()
  }).catch(reject)
  return stop
}
