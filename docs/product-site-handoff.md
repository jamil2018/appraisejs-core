# Publish product guides from a pinned core revision

Core owns the [guide index](product/README.md) and its linked instructions. The Astro/Starlight site owns
routes, navigation, branding, components, screenshots and video. Keep a reviewed full core commit SHA in
site build configuration. Resolve a release tag to its commit once during review. Never resolve a moving branch
or npm default during a site build.

## Candidate handoff

Use the [release rehearsal](release-rehearsal.md) candidate's version and full core SHA. Keep the site on
`appraise-1.0-docs-release` for review. Check out core at that SHA, run the site's
`node scripts/step-reference.mjs "$CORE"` against the installed checkout, and reconcile the reference index,
installation commands, displayed and copied landing commands, all eight guides and the older-project warning.
Build with the reviewed site URL. Check media, video, navigation, fragments and mobile layout in preview.
Follow the active Install AppraiseJS link from the landing page. In the installation guide, click Copy and
compare the detached checkout and revision link to the full core SHA. Check the stated app, CLI and scaffolder
version. Before publication, use source setup and omit npm commands or clearly mark the pinned example as unavailable. Preserve historical recording credits at their
original revisions. Record the exact site SHA, numeric GitHub deployment ID, preview origin and reviewed pins. Any pin change invalidates that review.
Keep production unchanged until both package installs and the release have been independently approved.

## Additive dry run

Use a fresh disposable export of the site and a separate trusted core checkout containing the pinned commit.
The example targets the site layout at `jamil2018/appraisejs-docs` commit
`d20c781d77528db46394bfcab0c1d8602cfe9ea8`. From the export root, set `CORE` to the checkout path and
`CORE_SHA` to the reviewed 40-character commit ID. Run this Python 3 step before `npm ci` and `npm run build`.
It reads committed blobs even if the checkout has other edits. An existing destination stops generation.
Discard the export after review. Never commit generated pages.

```python
import json, os, re, subprocess
from pathlib import Path

sha = os.environ["CORE_SHA"]
def git(*args):
    return subprocess.check_output(["git", "-C", os.environ["CORE"], *args], text=True)

if not re.fullmatch("[0-9a-f]{40}", sha) or git("cat-file", "-t", sha).strip() != "commit":
    raise ValueError("Expected a full core commit ID")
root = Path("src/content/docs/product")
root.mkdir()
base = "https://github.com/jamil2018/appraisejs-core/blob/" + sha + "/"
paths = git("ls-tree", "-r", "--name-only", sha, "docs/product").splitlines()
def rewrite(match):
    target = match[1]
    if target.startswith(("https://", "http://", "#")):
        return match[0]
    path, _, fragment = target.partition("#")
    resolved = os.path.normpath(os.path.join("docs/product", path))
    git("cat-file", "-e", sha + ":" + resolved)
    if resolved in paths:
        slug = Path(resolved).stem
        url = "/product/" + ("" if slug == "README" else slug + "/")
    else:
        url = base + resolved
    return "](" + url + ("#" + fragment if fragment else "") + ")"

for path in paths:
    if not re.fullmatch(r"docs/product/(README|[a-z-]+)\.md", path):
        raise ValueError("Review new dependency " + path)
    heading, body = git("show", sha + ":" + path).split("\n", 1)
    if not heading.startswith("# "):
        raise ValueError(path)
    name = "index.md" if path.endswith("/README.md") else Path(path).name
    page = "---\ntitle: " + json.dumps(heading[2:]) + "\n---\n"
    (root / name).write_text(page + re.sub(r"\]\(([^)]+)\)", rewrite, body), encoding="utf8")
```

This adapter covers the current flat Markdown files and simple inline links. There are no component imports or
media assets in the guides. Review the adapter before introducing other Markdown link forms, nested paths or assets.
Check `dist/product/index.html`, all eight linked pages and their fragments. Check anonymous access to pinned
GitHub references before publication. If core is private, stage the reviewed operator references and their
dependencies from the same SHA or provide public equivalents before cutover.

## Route and presentation review

- Keep existing `/getting-started/` routes for installation, quick-start, creating-tests, running-tests and
  viewing-reports. Each has a matching guide slug. Retain overview and troubleshooting. Preserve incoming
  fragments with aliases where headings changed. Add Chat and Journey to the explicit sidebar in `astro.config.mjs`.
- Preserve the MDX presentation in site-owned wrappers. Keep DocHero, TaskChecklist, OutcomeCard and UIPath,
  their relative imports and `public/docs/media/` assets in the site. Feed wrappers from generated sections,
  removing duplicate instructions only after parity review. Check videos and captions against current controls.
- Reconcile overlapping Build Tests, Run and Analyze and legacy CLI references. Link to the appropriate
  generated guide. Audit old deep links, screenshots, search and navigation in preview, including mobile.
  Keep the landing page and existing routes live throughout. Roll back by restoring the previous pin and wrappers.
