# divergex-docs

The Divergex documentation site: a [Fumadocs](https://fumadocs.dev) app (Next.js)
that renders the guides of every Divergex project.

## Projects

`projects.json` lists them:

```json
{
  "dxcore": {
    "repo": "divergex/dxcore",
    "ref": "main",
    "docs": "docs",
    "paths": ["crates/core/examples"],
    "api": {
      "url": "https://github.com/divergex/dxcore/releases/download/api-docs/api-docs.tar.gz",
      "out": "target/doc"
    }
  }
}
```

- `docs`: directory in the project repo that holds the guides (`.mdx`, a
  `meta.json` with `"root": true`, and any images).
- `paths`: other directories the guides quote code from.
- `ref`: branch or tag to build from.
- `api.url`: the tarball with the project's API reference, published by its CI.
- `api.out`: where a local checkout builds it, used by `--local ... --api`.

To add a project, add an entry and follow the contract below.

### What a project provides

```
<project>/docs/
  meta.json        { "title": "...", "root": true, "pages": ["index", ...] }
  index.mdx        landing page
  *.mdx            guides, with frontmatter `title` and `description`
```

Plain `.md` files in `docs/` (a contributor README, for instance) are not synced.

Code is quoted from the project's own compiled examples. A line
inside a code fence

````md
```rust
{{#include crates/core/examples/order_book.rs:setup}}
```
````

is replaced with the lines between `ANCHOR: setup` and `ANCHOR_END: setup`
comments in that file (the whole file without `:setup`). The path is relative to
the project's repository root, and the snippet is dedented.

Diagrams use ` ```mermaid ` fences. Links to other guides use relative file
paths (`./exchange.mdx`).

### API reference

Each project builds its own API reference (rustdoc, odoc, Sphinx, ...) in its
CI and publishes it as a tarball whose contents are the tool's output root.
This site downloads it (`api.url`) and serves it at `/api/<project>/`, so
guides link to it by path, for example
`/api/dxcore/dxcore/trading/index.html` (project `dxcore`, crate `dxcore`).
The sync fails if a guide links to an `/api/...` page that is not in the
tarball.

dxcore publishes `api-docs.tar.gz` on a rolling `api-docs` release of
`divergex/dxcore`, replaced each time it is published. The download needs no
token, so the project repo must be public.

## Develop

```bash
pnpm install
pnpm sync --api                 # clone every project (sparse, shallow), download its API docs
pnpm dev                        # http://localhost:3000
```

`content/docs/<project>/` and `.cache/` are generated and git-ignored. Edit the
guides in the project repo, not here.

Use a checkout on disk instead of git, and only one project. With `--api`, a
`--local` project contributes its own build (`api.out`, built by the project,
for dxcore `scripts/docs.sh api`) instead of the published tarball:

```bash
pnpm sync --local dxcore=../dxcore --only dxcore --api
pnpm sync --local dxcore=../dxcore --only dxcore --api --watch   # re-sync guides on every change
```

`--watch` mirrors only what changed, so the dev server reloads the edited page.
It watches the project's `docs` directory and its `paths`, so editing a quoted
example refreshes the guides that include it.

Private repositories: set `GITHUB_TOKEN`. `DOCS_GIT_BASE` overrides
`https://github.com`.

## Build

```bash
pnpm sync --api && pnpm build
```

A project's CI should re-trigger this build when its guides or examples change.

## Layout

| Path | Purpose |
| --- | --- |
| `projects.json` | Project manifest read by the sync script |
| `scripts/sync-docs.mjs` | Copies guides in and expands `{{#include}}` |
| `content/docs/index.mdx` | Platform-level pages (not owned by a project) |
| `content/docs/<project>/` | Generated copy of a project's guides |
| `lib/source.ts` | Content loader; edit links point at the project repo |
| `components/mermaid.tsx` | Client-side Mermaid renderer |
