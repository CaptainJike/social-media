import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REFERENCE = Path(os.environ.get("STUDIO_PLATE", ROOT / "models" / "reference-unconfigured"))
