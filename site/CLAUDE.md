# site

The public site, https://yoicks.y011d4.com/: `pnpm run build` here makes all of it in `site/dist`. Each part's header
says how it works:

- the landing at `/`, `static/index.html`: hand-written, both languages in one page;
- the docs, `docs/` (VitePress, base `/docs/`; `docs/.vitepress/config.mts`): `en/` and `ja/` with the same pages, which
  the config checks. A new page goes into the tables of the root's `README.md` and `README.ja.md` too;
- the rest of `static/`, copied as is: `screens/`, the landing's screenshots, which `sh site/screens.sh` makes and you
  commit; `vrt/`, the PR screenshots' viewer (tools/e2e/CLAUDE.md);
- then `check-links.mjs`: every link, image and anchor inside the site.

`.github/workflows/pages.yml` deploys it from main when a push changes what the build reads (its `paths`); PRs only
build it, in ci.yml's `docs` job. Trap: a file outside `site/` that the build starts reading goes into those `paths`
too.

Its own package of the pnpm workspace (`site/package.json`, VitePress 2 alpha pinned exactly), installed alone
(`--filter herdr-yoicks-docs`): the app's dependencies, its build (`--filter herdr-yoicks`) and the binary never see it.
