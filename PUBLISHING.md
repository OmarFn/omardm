# Publishing OmarDM — Publisher: MD Omar Faruque

Repo: https://github.com/OmarFn/omardm
Site: https://omarfn.github.io/omardm/
Releases: https://github.com/OmarFn/omardm/releases/latest

## How publishing works
- Push to `main` touching `site/` (or assets/scripts) -> pages.yml
  restores the logo from `assets/*.b64`, enables Pages if needed
  (source: GitHub Actions) and deploys `site/` automatically.
  Site download buttons point to /releases/latest, so they always
  serve the newest release with no site edit.
- Release: push a tag `vX.Y.Z`, OR bump `version` in package.json
  (plus main.js VERSION + extension/manifest.json) on main.
  release.yml then builds the Windows NSIS installer + extension zip
  + SHA256SUMS.txt on windows-latest and creates the tag and GitHub
  Release itself. If that release already exists, a main push is a
  no-op. Binary artwork is stored as base64 text in `assets/` and
  restored by `scripts/restore-assets.js`; yt-dlp/ffmpeg are fetched
  in CI (not committed).

## In-app update
Installed OmarDM checks GitHub Releases on startup and via
Settings -> Check for updates; "Update OmarDM to vX" downloads the
Setup asset, verifies SHA-256 against SHA256SUMS.txt, and launches
the installer.

## Microsoft Store
See microsoft-store/README.md. Needs Omar's Partner Center developer
account ($19 individual, he pays/verifies) — cannot be completed
from GitHub.
