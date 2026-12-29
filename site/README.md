# Documentation website

Run these commands from the repository root with Node.js 22.13 or newer.

```sh
npm ci --prefix site --ignore-scripts
npm --prefix site run build
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist/pages
```

Open [the local preview](http://127.0.0.1:8080/). You can also open `dist/pages/index.html` directly after building. The site uses relative links and needs no server-side code. Only the generated directory belongs in the Pages artifact.

## Editing

- [Desktop reference](../docs/REFERENCE.md) supplies the documentation section.
- [User guide](../docs/USER-GUIDE.md) is shared with the desktop app. Use its existing formatting conventions and check both renderings when changing it.
- Each second-level Markdown heading becomes a page. Third-level headings populate the page contents. Keep titles stable to preserve links.
- The search index is generated at build time. The browser searches it locally. The sample comes from [moonrise.har](../docs/samples/moonrise.har).

## Deployment

Every push to `main` triggers the [Documentation site workflow](../.github/workflows/pages.yml). It builds the site, checks links and publishes `dist/pages` to [GitHub Pages](https://rociiu.github.io/wirestoat/). Pull requests that touch site files run the build and checks without publishing.

Keep **Settings → Pages → Source** set to **GitHub Actions**. No separate push to `gh-pages` is needed. To retry a deployment manually, open **Actions → Documentation site → Run workflow** and select `main`.
