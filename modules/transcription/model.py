import json
import os
from pathlib import Path


def local_model():
    spec = json.loads((Path(__file__).resolve().parents[2] / "models/manifest.json").read_text())[
        "speech"
    ]
    home = Path(os.environ.get("HF_HOME", Path.home() / ".cache/huggingface"))
    hub = Path(os.environ.get("HF_HUB_CACHE", home / "hub"))
    path = (
        hub / ("models--" + spec["repository"].replace("/", "--")) / "snapshots" / spec["revision"]
    )
    return str(path) if (path / "model.bin").is_file() else "small"
