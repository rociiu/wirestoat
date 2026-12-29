import { useLayoutEffect, useRef, useState } from 'react'
import guide from '../../../../docs/USER-GUIDE.md?raw'
import sample from '../../../../docs/samples/moonrise.har?raw'
import { copyText } from '@/lib/clipboard'
import { modalFocus } from '@/lib/modalFocus'
import { Icon } from './Icon'
import { useOverlay } from './Menu'

// The offline guide and repository docs share one source. Only render the small
// set of Markdown elements used in the guide, with no HTML or external links.
const chapters = guide.replace(/\r\n/g, '\n').split(/^## /m).slice(1).map((source, index) => {
  // Keep multiline examples together, including blank lines within them.
  const [title, ...lines] = source.split('\n')
  const blocks = lines.join('\n').match(/^```text\n[\s\S]*?^```$|^.+(?:\n.+)*/gm) ?? []
  const text = source.replace(/\*\*|```text|`|\]\(samples\/moonrise\.har\)/g, '').toLowerCase()
  return { index, title, blocks, text }
})
const sampleUrl = 'data:application/json;charset=utf-8,' + encodeURIComponent(sample)
const screenshots = import.meta.glob<string>('../../../../docs/screenshots/*.png', {
  eager: true, query: '?url', import: 'default'
})

function GuideScreenshot({ file, caption }: { file: string; caption: string }) {
  const preview = useRef<HTMLDialogElement>(null)
  const src = screenshots['../../../../docs/screenshots/' + file]
  return (
    <figure className="guide-shot">
      <button type="button" onClick={() => preview.current?.showModal()} aria-label={'Enlarge screenshot. ' + caption}>
        <img src={src} alt={caption} />
        <span>Enlarge</span>
      </button>
      <figcaption>{caption}</figcaption>
      <dialog ref={preview} aria-label={caption} onKeyDown={e => e.stopPropagation()}
        onClick={() => preview.current?.close()}>
        <button type="button" className="btn">Close screenshot</button>
        <img src={src} alt={caption} />
      </dialog>
    </figure>
  )
}

function highlight(text: string, term: string) {
  if (!term) return text
  const lower = text.toLowerCase()
  const parts = []
  let start = 0
  for (let at = lower.indexOf(term); at !== -1; at = lower.indexOf(term, start)) {
    parts.push(text.slice(start, at), <mark key={at}>{text.slice(at, at + term.length)}</mark>)
    start = at + term.length
  }
  return [...parts, text.slice(start)]
}

function Observatory() {
  return (
    <svg className="guide-moon" viewBox="0 0 150 88" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round">
      <path fill="var(--accent-soft)" d="M3 77 37 55 54 63 95 46 144 77Z" stroke="none" />
      <path d="m4 77 33-22 18 9m41-17 48 30M13 78h124" opacity=".55" />
      <path d="M115 9a14 14 0 1 0 17 17 14 14 0 0 1-17-17Z" fill="var(--accent-soft)" />
      <path d="M14 36h8m-4-4v8m42-27h6m-3-3v6m32 2h2m-57-4h1m86 35h1M33 42h1" />
      <path fill="var(--bg-panel)" d="M55 77V59a24 24 0 0 1 48 0v18Z" />
      <path d="M79 35q13 5 13 24m-40 0h54M62 66h2m7 0h2m7 0h2m7 0h2" />
      <path d="m62 46-21-19 6-7 22 19Zm-23-20 7-8" fill="var(--bg-panel)" />
    </svg>
  )
}

function GuideBlock({ block, term }: { block: string; term: string }) {
  const inline = (text: string) => text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part, i) => {
    if (part.startsWith('**')) return <strong key={i}>{highlight(part.slice(2, -2), term)}</strong>
    if (part.startsWith('`')) return <code key={i}>{highlight(part.slice(1, -1), term)}</code>
    return highlight(part, term)
  })

  if (block.startsWith('### ')) return <h3>{inline(block.slice(4))}</h3>
  if (block.startsWith('> ')) return <aside>{inline(block.slice(2))}</aside>
  if (block.startsWith('```text')) {
    const example = block.split('\n').slice(1, -1).join('\n')
    return (
      <div className="guide-example">
        <button className="btn sm" onClick={() => void copyText(example, 'Example copied')}>
          <Icon name="copy" size={13} /> Copy example
        </button>
        <pre>{highlight(example, term)}</pre>
      </div>
    )
  }
  const shot = block.match(/^!\[(.+)\]\(screenshots\/([\w-]+\.png)\)$/)
  if (shot) return <GuideScreenshot file={shot[2]} caption={shot[1]} />
  const download = block.match(/^\[(.+)\]\(samples\/moonrise\.har\)$/)
  if (download) return (
    <a className="btn guide-download" download="moonrise.har" href={sampleUrl}>
      <Icon name="import" size={14} /> {inline(download[1])}
    </a>
  )
  if (/^(1\.|-) /.test(block)) {
    const List = block.startsWith('-') ? 'ul' : 'ol'
    return <List>{block.split('\n').map((line, i) => <li key={i}>{inline(line.replace(/^(\d+\.|-) /, ''))}</li>)}</List>
  }
  return <p>{inline(block)}</p>
}

export function UserGuide({ chapter, onChapter, onClose }: {
  chapter: number
  onChapter(index: number): void
  onClose(): void
}) {
  useOverlay(true)
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const article = useRef<HTMLElement>(null)
  const nav = useRef<HTMLElement>(null)
  const term = query.trim().toLowerCase()
  const results = chapters.filter(c => c.text.includes(term))
  const position = results.findIndex(c => c.index === chapter)
  const current = results[position]

  function clearSearch() {
    setQuery('')
    search.current?.focus()
  }

  function turnPage(offset: number) {
    onChapter(results[position + offset].index)
    article.current?.focus()
  }

  function filter(value: string) {
    setQuery(value)
    const q = value.trim().toLowerCase()
    if (!q) return
    const match = chapters.find(c => c.title.toLowerCase().includes(q)) ?? chapters.find(c => c.text.includes(q))
    if (match) onChapter(match.index)
  }

  useLayoutEffect(() => {
    article.current?.scrollTo(0, 0)
    article.current?.querySelector('mark')?.scrollIntoView({ block: 'nearest' })
    nav.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [chapter, term])

  return (
    <div className="overlay-backdrop dim" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="dialog guide" role="dialog" aria-modal="true" aria-label="User Guide" ref={modalFocus}
        onKeyDown={e => {
          if (e.key !== 'Escape') return
          e.stopPropagation()
          if (!query) return onClose()
          clearSearch()
        }}>
        <header className="guide-head">
          <Icon name="book" size={20} />
          <strong>User Guide</strong>
          <div className="search guide-search">
            <Icon name="search" size={14} />
            <input data-initial-focus ref={search} type="text" aria-label="Search guide" placeholder="Search the guide…"
              value={query} spellCheck={false} onChange={e => filter(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') article.current?.focus()
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  const next = results[position + (e.key === 'ArrowDown' ? 1 : -1)]
                  if (next) onChapter(next.index)
                }
              }} />
            {query && <button className="icon-btn sm" aria-label="Clear guide search" onClick={clearSearch}>
              <Icon name="close" size={12} />
            </button>}
          </div>
          <button className="icon-btn" aria-label="Close user guide" title="Close user guide" onClick={onClose}>
            <Icon name="close" size={17} />
          </button>
        </header>
        <nav ref={nav} className="guide-nav" aria-label="Guide chapters">
          <div role="status" className="guide-label">
            {term ? results.length + (results.length === 1 ? ' chapter' : ' chapters') : 'Contents'}
          </div>
          {results.map(c => (
            <button key={c.index} aria-current={c === current ? 'page' : undefined} onClick={() => onChapter(c.index)}>
              <span>{String(c.index + 1).padStart(2, '0')}</span>{c.title}
            </button>
          ))}
        </nav>
        {current ? (
          <>
            <article className="guide-page" ref={article} tabIndex={0} aria-labelledby="guide-title">
              {chapter < 2 && <Observatory />}
              <h2 id="guide-title" aria-live="polite">{highlight(current.title, term)}</h2>
              {current.blocks.map((block, i) => <GuideBlock block={block} term={term} key={i} />)}
            </article>
            <footer className="guide-foot">
              <button className="btn ghost" disabled={!position} onClick={() => turnPage(-1)}>
                <Icon name="back" size={13} /> Previous
              </button>
              <span className="grow" />
              {position + 1 < results.length
                ? <button className="btn" onClick={() => turnPage(1)}>
                    {results[position + 1].title} <Icon name="forward" size={13} />
                  </button>
                : <button className="btn" onClick={onClose}>Done</button>}
            </footer>
          </>
        ) : (
          <div className="guide-empty">
            <Icon name="search" size={25} />
            <h2>No matching chapters</h2>
            <p>Try a shorter phrase, like “backup” or “notes”.</p>
            <button className="btn" onClick={clearSearch}>Show all chapters</button>
          </div>
        )}
      </div>
    </div>
  )
}
