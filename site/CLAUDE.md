# site

- `site/` — the public site, https://yoicks.y011d4.com/, which `.github/workflows/pages.yml` deploys from main
  when a push changes what the build reads (its `paths`: `site/` and three root files; a file outside `site/` the build
  starts reading goes there too). PRs only build it, in ci.yml's `docs` job. `pnpm run build` there makes all of it in `site/dist`: the landing at
  `/` (`static/index.html`, hand-written, both languages in one page: `?lang=en|ja`, else the last choice, else the
  browser's), the docs (`docs/`, VitePress, base `/docs/`: `en/` and `ja/` with the same pages, which the config
  checks; the language menu, hreflang and `sitemap.xml` pair them), `static/` copied as is (`screens/`: the landing's screenshots, which `sh site/screens.sh` makes from
  `tools/shots-fixture/`'s made-up data with the PR screenshots' own tool and ImageMagick, committed; `/vrt/`: the PR
  screenshots' viewer, below), then `check-links.mjs` (every link, image and anchor inside the site). Its own package of the
  pnpm workspace (`site/package.json`, VitePress 2 alpha pinned exactly; installed alone, `--filter herdr-yoicks-docs`):
  the app's dependencies, its build (`--filter herdr-yoicks`) and the binary never see it (`go:embed` takes `web/dist*` only)
