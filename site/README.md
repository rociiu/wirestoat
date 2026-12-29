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

The [live site](https://rociiu.github.io/wirestoat/) publishes from the root of the separate `gh-pages` branch. After building and previewing the site, update that branch from a temporary worktree. Review the staged file list before committing.

```sh
git fetch origin gh-pages
git worktree add --detach ../wirestoat-pages origin/gh-pages
git -C ../wirestoat-pages rm -r .
cp -R dist/pages/. ../wirestoat-pages/
git -C ../wirestoat-pages add -A
git -C ../wirestoat-pages diff --cached --stat
git -C ../wirestoat-pages commit -m "Update Wirestoat documentation"
git -C ../wirestoat-pages push origin HEAD:gh-pages
git worktree remove ../wirestoat-pages
```

The [Documentation site workflow](../.github/workflows/pages.yml) checks links and builds the site on relevant pull requests and pushes. To switch from branch publication to automatic deployment from main, select **GitHub Actions** under **Settings → Pages → Source** and set the Actions repository variable `PAGES_DEPLOY_FROM_ACTIONS` to `true`. Then run **Actions → Documentation site → Run workflow** on main.
