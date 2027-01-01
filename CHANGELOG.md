## 2.8.8
- Black bar crop is now PERMANENT by default (GPU hevc_amf up to 4K, CPU libx265 fallback). Verified on Omar's real 4K file (pAIApw8X9Vw, 3840x2160 VP9): detection was correct (crop 3840x1644, y=252) but the instant MP4 clap metadata crop is ignored by PotPlayer, so bars stayed visible. Metadata crop is now explicit-opt-in only

## 2.8.7
- Black bar detection rebuilt: per-row colour analysis of sampled frames (neutral near-black bars vs saturated dark-blue content) — single-threshold cropdetect missed real YouTube bars that encode above pure black; cropdetect at limit 16/20/24 kept as fallback

## 2.8.6
- Black bar crop fixed for dark scenes: cropdetect limit 32 ate dark-blue stage content and found no bars; now limit=16, mode=black, reset=1, 10 sample points, dark/full-frame samples no longer veto real bars
- Crop is fastest-path first, no encode-level time/CPU by default: instant container metadata crop (MP4 clap box / MKV PixelCrop via mkvpropedit when present, stream-copy remux for other containers), then GPU hevc_amf encode up to 4K, CPU libx265 only as last resort (8K or AMF missing/failing, labelled as such). Pressing "Crop black bars" again on a metadata-cropped MP4 does a permanent GPU/CPU re-encode crop

## 2.8.5
- Black bar crop is now ON by default (existing settings migrated on once; turning it off in Settings sticks) — 2.8.4 shipped it default-off so it never ran
- "Crop black bars" button on completed video rows: crops an existing file in place (same cropdetect consensus + H.265, progress, no-bars/failure note, original untouched if no bars)
- Crop outcome is never silent: every video row shows cropped / no black bars / skipped with reason (off in Settings, ffmpeg missing, playlist, audio, expected checksum)

## 2.8.4
- Black bar crop (auto) setting (default off): cropdetect samples, letterbox/pillarbox crop, H.265 CRF22 re-encode, audio copy; no bars = original untouched


## 2.8.3
- 8K Original + 8K Re-encode (PC playable) options
- H.265 libx265 CRF22 re-encode with bitrate cap, est size
