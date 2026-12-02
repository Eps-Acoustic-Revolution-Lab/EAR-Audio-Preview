"""Build the README GIFs and provenance from one finished capture."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from PIL import Image, ImageChops, ImageStat

SCENES = ("multi-audio-workflow", "single-audio-workflow")
ROOT = Path(__file__).resolve().parents[2]
CAPTURE = ROOT / "bench/demo-captures"


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def optimize_gif(gif, magick):
    """Compare decoded frames before replacing an assembled GIF."""
    with TemporaryDirectory(dir=gif.parent) as work:
        candidate = Path(work) / gif.name
        subprocess.run(
            [magick, str(gif), "-coalesce", "-layers", "Optimize", str(candidate)],
            check=True,
        )
        with Image.open(gif) as original, Image.open(candidate) as compact:
            if (original.n_frames, original.size, original.info["loop"]) != (
                compact.n_frames,
                compact.size,
                compact.info["loop"],
            ):
                raise ValueError(f"GIF optimization changed frame count, size or looping: {gif.name}")
            errors = []
            for i in range(original.n_frames):
                original.seek(i)
                compact.seek(i)
                if original.info["duration"] != compact.info["duration"]:
                    raise ValueError(f"GIF optimization changed frame {i} timing: {gif.name}")
                difference = ImageChops.difference(original.convert("RGB"), compact.convert("RGB"))
                errors.append(sum(ImageStat.Stat(difference).mean) / 3)
            if max(errors) > 3:
                raise ValueError(f"GIF optimization changed frame content: {gif.name}")
        if candidate.stat().st_size >= gif.stat().st_size:
            return {}
        original_bytes = gif.stat().st_size
        candidate.replace(gif)
        return {
            "optimization": "ImageMagick coalesce and Optimize layers",
            "unoptimizedBytes": original_bytes,
            "maxMeanChannelError": round(max(errors), 4),
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assembler", type=Path, help="build-demo-gif/scripts/assemble_gif.py")
    parser.add_argument("--out", type=Path, default=CAPTURE / "release-assets")
    parser.add_argument(
        "--magick",
        help="Optional ImageMagick executable for smaller, frame-verified GIFs",
    )
    args = parser.parse_args()
    version = json.loads((ROOT / "package.json").read_text())["version"]
    capture = json.loads((CAPTURE / "capture-report.json").read_text())
    if tuple(entry["scene"] for entry in capture) != SCENES:
        raise ValueError("Capture both scenes in the default order before assembly")
    if {entry.get("uiTheme") for entry in capture} != {"emerald"}:
        raise ValueError("Capture both scenes with the Mineral Emerald theme")
    preset = json.loads((CAPTURE / "host-cache/source.json").read_text())
    if sha256(CAPTURE / "host-cache/hd650.txt") != preset["sha256"]:
        raise ValueError("Cached EQ preset does not match its recorded SHA-256")

    args.out.mkdir(parents=True, exist_ok=True)
    gifs = []
    for scene, entry in zip(SCENES, capture):
        storyboard = CAPTURE / scene / "storyboard.json"
        data = json.loads(storyboard.read_text())
        if not data["footer"].startswith(f"EAR Audio Preview {version}  /"):
            raise ValueError(f"{scene} was captured for a different release")
        if data["expected_frames"] != entry["frames"] or entry["browserErrors"]:
            raise ValueError(f"Incomplete capture: {scene}")
        for record in data["frames"]:
            state = json.loads((storyboard.parent / record["source"]).read_text())
            if state.get("theme") != entry["uiTheme"]:
                raise ValueError(f"Unexpected UI theme in frame: {record['id']}")
            if state["bundleHashes"] != entry["bundleHashes"] or state["audioSources"] != entry["audioSources"]:
                raise ValueError(f"Frame provenance does not match its scene: {record['id']}")
        gif = args.out / f"{scene}.gif"
        subprocess.run([sys.executable, str(args.assembler), str(storyboard), str(gif)], check=True)
        optimization = optimize_gif(gif, args.magick) if args.magick else {}
        with Image.open(gif) as image:
            frames = image.n_frames
            dimensions = list(image.size)
            delays = []
            for i in range(frames):
                image.seek(i)
                image.load()
                delays.append(image.info["duration"])
        if delays != [frame["duration_ms"] for frame in data["frames"]]:
            raise ValueError(f"Decoded frame timing or order differs: {scene}")
        gifs.append({
            "name": scene,
            "path": f"assets/demos/{gif.name}",
            "bytes": gif.stat().st_size,
            "sha256": sha256(gif),
            "dimensions": dimensions,
            "frames": frames,
            "milliseconds": sum(delays),
            "storyboardSha256": sha256(storyboard),
            **optimization,
        })
    metadata = {
        "version": 3,
        "extensionVersion": version,
        "captureSurface": "Production webviews in Chromium with a local VS Code IPC adapter",
        "audioKind": "generated-demo-pcm" if all(source["ext"] == "wav" for source in capture[0]["audioSources"]) else "local-recordings",
        "preset": preset,
        "gifs": gifs,
        "capture": capture,
    }
    (args.out / "manifest.json").write_text(json.dumps(metadata, indent=2) + "\n")


if __name__ == "__main__":
    main()
