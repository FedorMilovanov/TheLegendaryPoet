"""Run with python scripts/test_audit_short.py. Generates a temporary local fixture."""
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import numpy as np

from audit_short import audit, compare


class PromoChecks(unittest.TestCase):
    def test_signed_lag_and_silence(self):
        a = np.random.default_rng(42).normal(size=12000)
        self.assertEqual(compare(a, np.roll(a, 480))["lag_ms"], 40)
        self.assertEqual(compare(a, np.roll(a, -240))["lag_ms"], -20)
        with self.assertRaises(ValueError):
            compare(a, np.zeros_like(a))

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "needs FFmpeg")
    def test_encoded_delivery(self):
        with tempfile.TemporaryDirectory() as root:
            ref = Path(root) / "source.wav"
            out = Path(root) / "encoded.mp4"
            def encode(*args):
                subprocess.run(["ffmpeg", "-nostdin", "-v", "error", *args], check=True, timeout=30)
            encode("-f", "lavfi", "-i", "anoisesrc=color=pink:duration=2:seed=9", ref)
            encode("-f", "lavfi", "-i", "testsrc2=size=180x320:rate=24:duration=1",
                   "-ss", "0.5", "-i", ref, "-t", "1", "-c:v", "libx264", "-threads", "2",
                   "-c:a", "aac", "-b:a", "192k", out)
            ok = audit(out, ref, .5, 24, 24, size=(180, 320))
            self.assertEqual(ok["errors"], [])
            self.assertEqual(ok["motion_and_sound_review"], "pending")
            bad = audit(out, ref, .4, 25, 30)
            for reason in ("geometry", "fps", "audio_match", "video_duration", "audio_duration"):
                self.assertIn(reason, bad["errors"])


if __name__ == "__main__":
    unittest.main()
