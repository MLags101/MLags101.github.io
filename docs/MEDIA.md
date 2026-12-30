# Photos & video

## Photos

- Put them in `src/content/projects/<slug>/images/` with **lowercase-kebab-case names**
  (`frame-v2.jpg`, not `IMG 6253.JPG`). GitHub Pages is case-sensitive; the build catches mistakes.
- Straight-from-phone files are fine: at build time Astro resizes them, converts to WebP and
  generates responsive sizes. For a lighter repo, keep sources ≤ 2400 px on the long edge.
- **Sideways photo?** Fix the file, not the page — rotate it in the Photos app or any editor and
  re-save. There's no CSS rotation anymore.
- Photos taken on a phone may contain GPS location. The migration stripped it from existing
  images; for new ones, export without location or re-save through any editor.
- Every image needs real `alt` text: say what's in the picture.

## Video

Videos are served from `public/media/<slug>/` (not optimized by the build), so encode them first:

1. Add a job to `scripts/videos.json`:
   ```json
   { "in": "C:/path/to/IMG_1234.MOV", "out": "public/media/<slug>/first-flight.mp4",
     "start": 3, "duration": 12, "audio": false }
   ```
2. `npm run media:videos` — H.264, ≤ 1280 px, ≤ 5 MB, plus a poster frame `first-flight.jpg`.
3. `<Video src="/media/<slug>/first-flight.mp4" caption="…" />`

One-off: `npm run media:videos -- in.mov public/media/<slug>/clip.mp4 --start 2 --duration 8`.

Needs ffmpeg on your PATH (`winget install -e --id Gyan.FFmpeg`, then open a new terminal).
If the poster comes out sideways, add `"rotate": "cw"` / `"ccw"` to the job and re-run with `--force`.

To cut out part of the frame, add `"crop": "width:height:x:y"` in source pixels.

## Placeholders

A placeholder holds a spot for a photo or video you don't have yet:

```mdx
<Placeholder file="racing-run.mp4" need="10–20 s of Remy driving a course" alt="…" caption="…" />
<Placeholder columns={2} items={[{ file: 'build-1.jpg', need: '…', alt: '…' }, …]} />
```

- `npm run dev` shows a labeled box. The published site shows nothing.
- To fill it, add a file with that name: photos in `src/content/projects/<slug>/images/`, videos in `public/media/<slug>/`. It then shows as a normal photo or video.
- `npm run lint:content` lists the open slots.

## ROS bags

`<BagReplay>` plays back a Nav2 route: map, lidar, planned path, driven path and speed.

```bash
pip install numpy mcap mcap-ros2-support
python scripts/import-bag.py path/to/run.mcap remy-nav-run
```

This writes `public/replays/<id>.json`. The script doesn't open camera topics or write dates, but the map is a floor plan of wherever the bag was recorded.

## The archive

`_archive/` (git-ignored, local only) holds everything removed in the 2026 redesign: the old Jekyll
site, unused photos/videos, and full-resolution originals of every migrated image
(`_archive/originals/`). `_archive/contact-sheet.html` shows each migrated image.
Also kept there: raw CAD exports (`_archive/cad-src/`) and the full-quality videos downloaded
from the old Behance pages (`_archive/media-src/behance/`), which `scripts/videos.json` encodes from. Back it up
somewhere — it is not in the repository. (Everything is also still in git history before the
`redesign/astro` branch.)
