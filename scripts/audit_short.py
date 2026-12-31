"""Decoded, local-only checks for a vertical promo. See suno/clips/PROMO.md."""
import argparse
import json
import math
import subprocess
from fractions import Fraction
from pathlib import Path

import numpy as np


def media(tool, *args):
    return subprocess.check_output([tool, "-v", "error", *map(str, args)], timeout=120)


def mono(path, start, duration):
    raw = media("ffmpeg", "-nostdin", "-xerror", "-ss", start, "-i", path, "-t", duration,
                "-map", "0:a:0", "-ac", 1, "-ar", 12000, "-f", "f32le", "-")
    return np.frombuffer(raw, "<f4").astype(float)


def compare(reference, actual):
    """Lag in samples. Positive means that the output is late."""
    n = min(len(reference), len(actual))
    if n < 1200:
        raise ValueError("audio is missing or too short")
    a, b = reference[:n] - reference[:n].mean(), actual[:n] - actual[:n].mean()
    energy = math.sqrt(float((a @ a) * (b @ b)))
    if energy < 1e-8:
        raise ValueError("silent audio cannot be aligned")
    length = 1 << (2 * n - 1).bit_length()
    corr = np.fft.irfft(np.fft.rfft(b, length) * np.fft.rfft(a, length).conj(), length) / energy
    radius = min(n - 1, 6000)
    lag = int(np.argmax(np.r_[corr[-radius:], corr[:radius + 1]])) - radius
    return {"lag_ms": round(lag / 12, 3), "correlation": round(float(corr[lag]), 6),
            "zero_lag": round(float(corr[0]), 6)}


def audit(path, source, start, frames, fps, cuts=(), size=(1080, 1920)):
    if start < 0 or frames < 1 or fps <= 0 or path.resolve() == source.resolve():
        raise ValueError("check source, start, frame count and rate")
    info = json.loads(media("ffprobe", "-show_streams", "-of", "json", path))["streams"]
    video, = [s for s in info if s["codec_type"] == "video"]
    audio, = [s for s in info if s["codec_type"] == "audio"]
    duration = frames / fps
    failures = []
    if (video["width"], video["height"]) != size or video.get("sample_aspect_ratio") != "1:1":
        failures.append("geometry")
    if abs(float(Fraction(video["avg_frame_rate"])) - fps) > .001:
        failures.append("fps")
    if abs(float(audio["duration"]) - duration) > .04:
        failures.append("audio_duration")
    if abs(float(audio.get("start_time", 0)) - float(video.get("start_time", 0))) > .02:
        failures.append("stream_offset")
    raw = media("ffmpeg", "-nostdin", "-xerror", "-threads", 2, "-i", path,
                "-map", "0:v:0", "-vf", "scale=72:128:flags=area,format=gray",
                "-fps_mode", "passthrough", "-f", "rawvideo", "-")
    y = np.frombuffer(raw, np.uint8).reshape(-1, 128, 72).astype(np.int16)
    if len(y) != frames or abs(float(video["duration"]) - duration) > .5 / fps:
        failures.append("video_duration")
    delta = np.abs(np.diff(y, axis=0)).mean(axis=(1, 2))
    peak = np.percentile(y, 99.5, axis=(1, 2))
    low = np.percentile(y, .5, axis=(1, 2))
    warnings = {"blank": np.flatnonzero((peak < 6) | (low > 249)).tolist(),
                "near_still": (np.flatnonzero(delta < .22) + 1).tolist(),
                "unexpected_change": [int(i) for i in np.flatnonzero(delta > 31) + 1
                                      if not any(abs(i - cut) <= 3 for cut in cuts)]}
    ref = mono(source, start, duration)
    out = mono(path, 0, duration)
    if min(len(ref), len(out)) < round(duration * 12000) - 240:
        failures.append("short_audio")
    sync = compare(ref, out)
    if abs(sync["lag_ms"]) > 10 or sync["zero_lag"] < .94:
        failures.append("audio_match")
    return {"frames": len(y), "fps": fps, "audio": sync, "errors": failures,
            "review": warnings, "color": [video.get(k) for k in ("color_space", "color_transfer",
            "color_primaries")], "motion_and_sound_review": "pending"}


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("export", type=Path)
    cli.add_argument("source_audio", type=Path)
    cli.add_argument("--start", type=float, required=True)
    cli.add_argument("--frames", type=int, required=True)
    cli.add_argument("--fps", type=lambda x: float(Fraction(x)), required=True)
    cli.add_argument("--cuts", type=int, nargs="*", default=[])
    args = cli.parse_args()
    result = audit(args.export, args.source_audio, args.start, args.frames, args.fps, args.cuts)
    print(json.dumps(result, indent=2))
    raise SystemExit(1 if result["errors"] else 0)
