import json
from pathlib import Path


def local_model():
    spec = json.loads(
        (Path(__file__).resolve().parents[2] / "models/manifest.json").read_text()
    )["speech"]
    path = (
        Path.home()
        / ".cache/huggingface/hub"
        / ("models--" + spec["repository"].replace("/", "--"))
        / "snapshots"
        / spec["revision"]
    )
    return str(path) if (path / "model.bin").is_file() else "small"
