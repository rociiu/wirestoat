const input = document.querySelector('.search input')
const results = document.querySelector('#results')
const directory = document.querySelector('aside details')
if (directory && matchMedia('(max-width: 800px)').matches) directory.open = false

function search() {
  const term = input.value.trim().toLowerCase()
  results.hidden = !term
  if (!term) return
  results.replaceChildren()
  const byTitle = page => page.title.toLowerCase().includes(term)
  const ranked = [...chapters].sort((a, b) => Number(byTitle(b)) - Number(byTitle(a)))
  for (const page of ranked) {
    const at = page.text.toLowerCase().indexOf(term)
    if (at < 0 && !byTitle(page)) continue
    const a = document.createElement('a')
    a.href = page.url
    a.textContent = page.title
    const snippet = document.createElement('span')
    const start = Math.max(0, at - 32)
    snippet.textContent = (start ? '…' : '') + page.text.slice(start, start + 108) + '…'
    a.append(snippet)
    results.append(a)
  }
  if (!results.children.length) results.textContent = 'No matches. Try “backup” or “notes”.'
}
input.addEventListener('input', search)
input.addEventListener('focus', search)
document.addEventListener('keydown', e => {
  if (e.key === '/' && e.target !== input && !e.metaKey && !e.ctrlKey) {
    e.preventDefault()
    input.focus()
  }
  if (e.key === 'Escape' && !results.hidden) {
    input.focus()
    results.hidden = true
  }
  if (results.hidden) return
  if (e.key === 'Enter' && e.target === input) results.firstElementChild?.click()
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    if (e.key === 'ArrowDown') (e.target === input ? results.firstElementChild : e.target.nextElementSibling)?.focus()
    else (e.target.previousElementSibling || input).focus()
  }
})
document.addEventListener('focusin', e => { if (!e.target.closest('.search')) results.hidden = true })
document.addEventListener('click', e => { if (!e.target.closest('.search')) results.hidden = true })
