import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync } from 'node:fs'
import { marked } from 'marked'

const repo = 'https://github.com/rociiu/wirestoat'
const out = '../dist/pages'
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
cpSync('assets', out, { recursive: true })
cpSync('../docs/screenshots', out + '/screenshots', { recursive: true })
cpSync('../docs/samples/moonrise.har', out + '/moonrise.har')
const save = (name, data) => writeFileSync(out + '/' + name, data)
save('.nojekyll', '')
const clean = text => text.replace(/<[^>]+>/g, ' ').replaceAll('&amp;', '&').replace(/\s+/g, ' ').trim()
const slug = text => text.toLowerCase().replace(/[^a-z0-9]+/g, '-')
function load(file, group) {
  return readFileSync('../docs/' + file + '.md', 'utf8').split(/^## /m).slice(1).map(section => {
    const [title, ...lines] = section.trim().split('\n')
    const headings = []
    const body = marked.parse(lines.join('\n')).replace(/<h3>(.*?)<\/h3>/g, (_, label) => {
      const id = slug(label)
      headings.push({ id, label })
      return '<h3 id="' + id + '">' + label + '</h3>'
    }).replace('href="samples/moonrise.har"', 'href="moonrise.har" class="button" download')
      .replace(/<p><img src="(screenshots\/[^"]+)" alt="([^"]+)"><\/p>/g,
        '<figure><a href="$1"><img src="$1" loading="lazy" alt="$2"></a><figcaption>$2 <a href="$1">Full size ↗</a></figcaption></figure>')
    return { title, group, body, headings, url: slug(title) + '.html' }
  })
}
const guide = load('USER-GUIDE', 'User guide')
const docs = load('REFERENCE', 'Documentation')
const pages = [...docs, ...guide]
const number = i => String(i + 1).padStart(2, '0')
const links = (list, current) => list.map((p,i) => `<a href="${p.url}" ${current === p ? 'aria-current="page"' : ''}><small>${number(i)}</small>${p.title}</a>`).join('')
const search = `<div class="search"><input type="search" aria-label="Search documentation" placeholder="Search docs and guide…" autocomplete="off"><kbd>/</kbd><div id="results" hidden></div></div>`
function shell(content, page) {
  const nav = list => `<a href="${list[0].url}" ${list.includes(page) ? 'aria-current="true"' : ''}>${list[0].group}</a>`
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${page ? page.title + ' · Wirestoat' : 'Wirestoat · Desktop documentation'}</title>
<meta name="description" content="Wirestoat desktop documentation and user guide. Learn to organize web activity, compare saved responses, and prepare reports.">
<link rel="icon" href="mark.svg"><link rel="stylesheet" href="style.css"><script defer src="index.js"></script><script defer src="search.js"></script></head>
<body><a class="skip" href="#main">Skip to content</a><header><div class="bar wrap">
<a class="brand" href="index.html"><img src="mark.svg" width="33" height="33" alt="">Wirestoat</a>
${search}<nav>${nav(docs)}${nav(guide)}<a href="${repo}">GitHub ↗</a></nav>
</div></header><main class="wrap" id="main">${content}</main>
<footer class="wrap"><span>Wirestoat · MIT License</span><a href="${repo}/issues">Report an issue ↗</a></footer></body></html>`
}
save('index.html', shell(`<section class="hero"><div><b>Desktop documentation</b>
<h1>Review web activity.<br><em>Explain what changed.</em></h1>
<p>Wirestoat keeps saved web requests, notes and reports together in one local desktop workspace for macOS, Windows and Linux.</p>
<div class="actions"><a class="button" href="${docs[0].url}">Get started →</a><a class="button secondary" href="${guide[0].url}">Read the user guide</a></div></div>
<a class="feature" href="${guide[1].url}"><img src="moon.svg" width="540" height="350" alt="An observatory under a golden moon">
<span><small>Offline tutorial</small>Compare two Moonrise schedules <i>↗</i></span></a></section>
<section class="gallery"><b>Inside Wirestoat</b><h2>Desktop screenshots</h2>
<div>${[['dashboard','Project dashboard'],['history','HTTP history'],['comparer','Schedule comparison']].map(([name,label]) =>
  `<a href="screenshots/${name}.png"><img src="screenshots/${name}.png" alt="Wirestoat ${label}">${label} ↗</a>`
).join('')}</div></section>
<section class="directory"><div><b>Step by step</b><h2>User guide</h2><p>Follow the Moonrise example with two fictional schedules. No live website or account required.</p>
<a download href="moonrise.har">Download the practice file (.har) ↓</a></div>
<div class="listing">${links(guide)}</div></section>
<section class="directory"><div><b>Reference</b><h2>Documentation</h2><p>Look up desktop settings, file formats and storage limits.</p></div>
<div class="listing">${links(docs)}</div></section>`))
for (const [i,p] of pages.entries()) {
  const pager = (target, label) => target ? `<a href="${target.url}"><small>${label}</small>${target.title}</a>` : '<span></span>'
  save(p.url, shell(`<div class="reader"><aside><details open><summary>Browse chapters</summary>
    <b>Documentation</b>${links(docs,p)}<b>User guide</b>${links(guide,p)}</details></aside>
    <article><b>${p.group}</b><h1>${p.title}</h1>${p.body}
    <nav class="pager">${pager(pages[i-1], '← Previous')}${pager(pages[i+1], 'Next →')}</nav></article>
    <nav class="toc"><b>On this page</b>${p.headings.map(h => `<a href="#${h.id}">${h.label}</a>`).join('')}</nav></div>`, p))
}
save('index.js', 'const chapters = ' + JSON.stringify(pages.map(({title, url, body}) => ({ title, url, text: clean(body) }))))
console.log('Generated', pages.length + 1, 'pages in', out)

// Check the generated HTML, including links introduced by Markdown edits.
const files = new Set(['index.html', ...pages.map(p => p.url)])
if (files.size !== pages.length + 1) throw Error('Duplicate chapter URL')
for (const file of files) {
  const html = readFileSync(out + '/' + file, 'utf8')
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1])
  if (new Set(ids).size !== ids.length) throw Error('Duplicate heading in ' + file)
  for (const [, href] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    if (href.startsWith('https://')) continue
    const [path, id] = href.split('#')
    const target = path ? readFileSync(out + '/' + path) : html
    if (id && !target.includes('id="' + id + '"')) throw Error('Broken link in ' + file + ' to ' + href)
  }
}
