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

Every push to `main` triggers the [Documentation site workflow](../.github/workflows/pages.yml). It builds Wirestoat and runs the [Moonrise walkthrough](../scripts/capture-docs.cjs) in an isolated Electron profile on a virtual display. The walkthrough imports only the fictional sample and uses a fixed date for notes and evidence.

The site uses the fresh captures immediately. When images change, the workflow also commits the updated PNGs in `docs/screenshots` to `main` for the README, Markdown guide and subsequent desktop builds. Pull the bot commit before your next push. Already installed apps retain their bundled guide until updated. Pull requests that touch site files run the site build and link checks without publishing.

To reproduce the captures locally, run `npm ci` and `npm run docs:screenshots` from the repository root on a desktop with room for a 1220 × 860 window. This replaces the seven sample PNGs. Run `npm run build` again to bundle the new images in the desktop app.

Keep **Settings → Pages → Source** set to **GitHub Actions**. No separate push to `gh-pages` is needed. To retry a deployment manually, open **Actions → Documentation site → Run workflow** and select `main`.
