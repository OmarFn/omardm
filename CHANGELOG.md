## 2.8.5
- Black bar crop is now ON by default (existing settings migrated on once; turning it off in Settings sticks) — 2.8.4 shipped it default-off so it never ran
- "Crop black bars" button on completed video rows: crops an existing file in place (same cropdetect consensus + H.265, progress, no-bars/failure note, original untouched if no bars)
- Crop outcome is never silent: every video row shows cropped / no black bars / skipped with reason (off in Settings, ffmpeg missing, playlist, audio, expected checksum)

## 2.8.4
- Black bar crop (auto) setting (default off): cropdetect samples, letterbox/pillarbox crop, H.265 CRF22 re-encode, audio copy; no bars = original untouched


## 2.8.3
- 8K Original + 8K Re-encode (PC playable) options
- H.265 libx265 CRF22 re-encode with bitrate cap, est size
