"""Compatibility entry for workbenches started before the Node worker upgrade."""
import os
from pathlib import Path

if __name__ == "__main__":
    os.execlp("node", "node", str(Path(__file__).with_suffix(".mjs")))
