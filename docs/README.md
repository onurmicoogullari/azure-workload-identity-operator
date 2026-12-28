# Documentation site

This directory contains the Docusaurus source for the Azure Workload Identity
Operator manual. Pull requests audit dependencies, lint, type-check, and build
the site; pushes to `main` publish successful builds to GitHub Pages at
<https://onurmicoogullari.github.io/azure-workload-identity-operator/>.

Repository administrators must select **GitHub Actions** as the publishing
source under **Settings → Pages → Build and deployment**.

## Local development

Node.js 20.19 or later is required. CI uses Node 24.

```bash
npm install
npm run start
```

Before review:

```bash
npm run audit
npm run lint
npm run typecheck
npm run build
```

## Dependency security

CI audits production and development dependencies after `npm ci` with
`npm run audit`, which fails on high or critical vulnerabilities. Run it after
updating dependencies.

`scripts/audit.mjs` allowlists advisories that have no patched release. Each
entry records why the exposure is acceptable, an owner, and an expiry date. The
audit fails after the expiry until the owner reviews the entry; see
`content/contributing/vulnerability-scanning.md` for the review steps. The
allowlist is currently empty.

The overrides in `package.json` keep transitive dependencies on patched versions
while their parents require older releases:

- `markdownlint-cli2` pins vulnerable `smol-toml`; use 1.9.0 or later.
- The webpack copy and CSS minimizer plugins require `serialize-javascript` 6;
  use 7.1.3 or later to address code execution, denial of service, and XSS
  advisories.
- `sockjs` requires `uuid` 8; use the patched CommonJS-compatible 11.1.1 release.
- `sockjs` requires `websocket-driver` 0.7; use 0.8.3 or later to address
  message corruption, denial of service, and memory exhaustion advisories. Only
  `webpack-dev-server` depends on SockJS, and Docusaurus keeps its default `ws`
  transport, so SockJS is never loaded.
- The cssnano 6 plugins used by Docusaurus require `postcss-selector-parser` 6;
  use 7.1.8 or later to address quadratic selector parsing.
- `svgo`, `renderkid`, and `cheerio` require `domutils` 2 or 3, `css-what` 6,
  and `css-select` 4 or 5; use `domutils` 4.1.0+, `css-what` 8.1.0+, and the
  matching `css-select` 7.0.0+ release to address denial-of-service, stack
  overflow, and selector delimiter handling advisories while keeping `svgo` and
  `renderkid` working. `cheerio` is incompatible with `css-select` 7 and
  `domutils` 4, but only `@docusaurus/plugin-content-blog` depends on it and
  `blog: false` disables that plugin.
- `cheerio` and `parse5-htmlparser2-tree-adapter` require `parse5` 7; use 8.1.1
  or later to address low-surrogate denial of service, matching `hast-util-raw`
  9.2.2.
- `@docusaurus/core` requires `tinypool` 1; use 2.1.2 or later to address
  prototype pollution leading to code execution. Docusaurus only loads it when
  `future.faster.ssgWorkerThreads` is enabled, which this site does not do.
- `mermaid` and `micromark-extension-math` require `katex` 0.16; use 0.18.2 or
  later to address a trust-restriction bypass.

Remove each override once its parent dependencies require patched versions.
Validate changes with a clean `npm ci`, the checks above, and a local development
server smoke test, since the SockJS overrides affect development tooling.

Documentation content lives in `content/`; navigation lives in `sidebars.ts`.
See `content/contributing/documentation.md` for writing and review guidance.
