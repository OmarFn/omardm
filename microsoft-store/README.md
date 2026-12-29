# OmarDM — Microsoft Store preparation

Publisher: **MD Omar Faruque**
App: **OmarDM** — professional Windows download manager
Status: **prep only — nothing has been submitted, and no Partner Center
account has been created by Muse.** The account, payment and final
submission must be done by Omar personally.

---

## 1. What you need first

1. **A Microsoft account** (the one you will keep long-term — the Store
   listing is tied to it).
2. **A Partner Center developer account:**
   https://partner.microsoft.com/dashboard/registration
   - **Individual account: US $19 one-time** registration fee.
   - Company account is US $99 one-time — not needed; register as an
     individual. (Prices are Microsoft's long-standing fees; confirm the
     amount shown on the registration page before paying.)
   - You will verify identity and enter tax/payout info only if you ever
     charge money. OmarDM is free, so payout setup can be skipped, but
     identity verification cannot.
3. **A Windows PC** for the MSIX build and local testing (electron-builder's
   `appx` target only runs on Windows).

## 2. Reserve the app name

1. Partner Center → **Apps and games** → **+ New product** → **MSIX or PWA app**.
2. Reserve the name **OmarDM**. If it is taken, fallbacks in order:
   `OmarDM Download Manager`, `OmarDM by MD Omar Faruque`.
3. Open **Product management → Product identity**. Copy these three values
   exactly — the package will be rejected if they do not match character
   for character:
   - **Package/Identity/Name** → `appx.identityName`
   - **Package/Identity/Publisher** (looks like `CN=XXXXXXXX-...`) → `appx.publisher`
   - **Package/Properties/PublisherDisplayName** → `appx.publisherDisplayName`
     (set this to **MD Omar Faruque** in Partner Center if editable)

## 3. Build the MSIX package (electron-builder `appx`)

The ready-to-paste config is in
[`electron-builder.appx.yml`](electron-builder.appx.yml) in this folder.
Either merge its `win`/`appx` sections into the root
`electron-builder.yml`, or build with it directly:

```powershell
npm ci
# fill in identityName / publisher from step 2 first!
npx electron-builder --win appx --config microsoft-store/electron-builder.appx.yml --publish never
```

Notes that matter:

- electron-builder's `appx` target produces an `.appx` package, which is
  the MSIX-family package the Store accepts for submission.
- **Do not code-sign the Store package yourself.** Microsoft re-signs it
  during certification. (For local sideload testing only, create a dev
  certificate whose publisher matches `appx.publisher`.)
- The bundled `bin/yt-dlp.exe` and `bin/ffmpeg.exe` ship inside the package
  via `extraResources`, same as the NSIS build. Keep `ffmpeg-LICENSE.txt`
  in the package.
- The browser extension cannot be installed by the Store package. The
  listing text (see below) tells users to load it from the app's
  Extension folder / GitHub release. Expect the certification reviewer to
  ask about this — the reviewer notes in step 6 cover it.
- OmarDM listens on `127.0.0.1:47821` for the extension. Inside an MSIX
  full-trust package this works; declare the `runFullTrust` restricted
  capability (already in the config snippet) and justify it in the
  submission (step 6).

### Tile / logo assets

electron-builder generates the standard tiles from `build/icon.png`
(512×512) if no `build/appx/` assets exist. For a polished listing, add
real assets to `build/appx/` before building:

| File | Size |
| --- | --- |
| `StoreLogo.png` | 50×50 |
| `Square44x44Logo.png` | 44×44 |
| `Square150x150Logo.png` | 150×150 |
| `Wide310x150Logo.png` | 310×150 |
| `Square310x310Logo.png` | 310×310 |

Use the navy/gold `logo.png` artwork; keep the background navy `#071426`
(the config snippet sets `backgroundColor` to match).

## 4. Test before submitting

1. Install the built `.appx` locally (double-click, or
   `Add-AppxPackage .\dist\OmarDM-*.appx` with a dev certificate).
2. Run through: first launch, add a download, pause/resume, scheduler,
   checksum, tray, settings persistence after closing the app, and the
   extension bridge with OmarDM running from the installed package.
3. Run the **Windows App Certification Kit** (ships with the Windows SDK)
   against the installed app and fix anything it flags.
4. Check the installed app writes settings/downloads only where a packaged
   app is allowed to (its package data folder / user Downloads folder) —
   packaged apps cannot write into their install directory.

## 5. Store listing

Ready-to-paste text is in this folder:

- [`listing-en.md`](listing-en.md) — English (primary listing)
- [`listing-bn.md`](listing-bn.md) — Bengali (add as a second language
  listing: Partner Center → Store listings → Add language → বাংলা)

Submission fields:

| Field | Value |
| --- | --- |
| Category | Utilities & tools |
| Pricing | Free |
| Privacy policy URL | `https://omarfn.github.io/omardm/privacy.html` (deployed from `site/privacy.html` by the Pages workflow — must be live before submitting) |
| Support contact | GitHub issues: https://github.com/OmarFn/omardm/issues |
| Age rating | Complete the IARC questionnaire honestly — a download utility with no user-generated content, no ads, no purchases |
| Screenshots | At least 1, ideally 4–5, PNG, 1366×768 or larger: main window with segment bars, browser toolbar on a video, scheduler, settings, checksum result. The placeholders on the website are **not** acceptable as Store screenshots — capture the real app. |
| Store logo | 300×300 PNG from `logo.png` |

## 6. Notes for the certification reviewer (paste into "Notes for certification")

> OmarDM is a general-purpose download manager published by MD Omar
> Faruque. It downloads files from URLs the user provides, using multiple
> connections with pause/resume, a scheduler and checksum verification.
>
> The `runFullTrust` capability is required because OmarDM is a Win32
> (Electron) desktop app: it needs a system tray icon, clipboard watching,
> writing downloads to the user's chosen folder, and a localhost listener
> (127.0.0.1:47821) that receives download links from the optional OmarDM
> browser extension. The listener accepts requests only from that
> extension. No data is sent to the publisher; there are no accounts, ads
> or analytics (see the privacy policy URL).
>
> The package bundles yt-dlp and ffmpeg (with licence file) to extract
> media links from pages the user pastes. OmarDM is a neutral tool like
> other download managers; the listing instructs users to download only
> content they have the right to download.
>
> No test account is needed — all features work immediately after install.
> To test: paste any direct file URL, press Add, then pause and resume.

## 7. After submission

- Certification usually takes a few days. If it fails, Partner Center
  shows the exact policy/test that failed — fix and resubmit the same
  product; do not create a new one.
- Updates: bump the version, rebuild the `.appx`, create a new submission
  on the same product. Store users then update automatically — unlike the
  GitHub Setup build, which stays manual.
- Keep publishing the GitHub release + website download in parallel; the
  Store version and the Setup version can coexist.

## Honest limits / decisions for Omar

- The $19 Partner Center fee and identity verification are yours to do;
  Muse cannot create the account or pay.
- Store policy 10.2 / intellectual-property rules: a download manager is
  allowed, but marketing must not promise downloading from specific
  services in violation of their terms. The listing text here is written
  to stay on the safe side of that — do not add "download YouTube videos
  free" style claims to the Store listing.
- If the name **OmarDM** is already reserved by someone else, use a
  fallback name from step 2 and update `productName` only in the appx
  config, not in the app itself.
