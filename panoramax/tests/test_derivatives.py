"""Drift test for the quality of the pictures Panoramax makes from ours.

zerops.yml raises the JPEG quality of the `sd.jpg`. Upstream has renamed that
setting once already (it was PICTURE_PROCESS_DEFAULT_TILES_JPEG_QUALITY), and
an unknown variable is ignored in silence: the photos would just look worse.
"""

import io
from pathlib import Path

import geovisio.utils.pictures as pnx_pictures
import yaml
from geovisio import config_app
from PIL import Image

SETTING = "PICTURE_PROCESS_DEFAULT_DERIVATIVES_JPEG_QUALITY"
DOC = "Docs/infra.md, secção 4"


def quality_in_zerops():
    config = yaml.safe_load((Path(__file__).resolve().parents[2] / "zerops.yml").read_text(encoding="utf-8"))
    pano = next(s for s in config["zerops"] if s["setup"] == "pano")
    quality = pano["run"]["envVariables"].get(SETTING)
    assert quality, f"O zerops.yml já não define {SETTING}. Mais em {DOC}."
    return str(quality)


class Files:
    def __init__(self):
        self.written = {}

    def write(self, path, data):
        self.written[path] = data


def test_the_sd_copy_has_the_quality_set_in_zerops(app, monkeypatch):
    quality = quality_in_zerops()
    # As in production: from the environment, through upstream's own reading.
    monkeypatch.setenv(SETTING, quality)
    before = dict(app.config)
    try:
        config_app.read_config(app, {"DB_URL": before["DB_URL"], "FS_URL": "mem://", "TESTING": True})
        photo = Image.effect_noise((640, 480), 40).convert("RGB")
        fs = Files()
        with app.app_context():
            pnx_pictures.createSDPicture(fs, pnx_pictures.Picture(type="flat", pillow_image=photo, width=640, height=480), "sd.jpg")
    finally:
        app.config.clear()
        app.config.update(before)

    expected = io.BytesIO()
    photo.save(expected, format="jpeg", quality=int(quality))
    made = Image.open(io.BytesIO(fs.written["sd.jpg"]))
    assert made.quantization == Image.open(expected).quantization, (
        f"O sd.jpg do Panoramax já não sai com a qualidade {quality} do zerops.yml: ver no changelog como se "
        f"chama agora a {SETTING}. Mais em {DOC}."
    )
