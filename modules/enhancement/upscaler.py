"""Real-ESRGAN model loader adapted from pixverse-cleaner. See accompanying license."""

import hashlib
import os
import json
import torch
import torch.nn as nn
import torch.nn.functional as F
from config.paths import ROOT

MODEL_PATH = (
    Path(os.environ.get("SOCIAL_MEDIA_MODELS", ROOT / "models")) / "realesr-animevideov3.pth"
)
SCALE = 4


class SRVGGNetCompact(nn.Module):
    def __init__(self, num_in_ch=3, num_out_ch=3, num_feat=64, num_conv=16, upscale=4):
        super().__init__()
        self.upscale = upscale
        # Layout: Conv, [PReLU, Conv] * num_conv, PReLU, Conv(out)
        self.body = nn.ModuleList()
        self.body.append(nn.Conv2d(num_in_ch, num_feat, 3, 1, 1))
        for _ in range(num_conv):
            self.body.append(nn.PReLU(num_parameters=num_feat))
            self.body.append(nn.Conv2d(num_feat, num_feat, 3, 1, 1))
        self.body.append(nn.PReLU(num_parameters=num_feat))
        self.body.append(nn.Conv2d(num_feat, num_out_ch * upscale * upscale, 3, 1, 1))
        self.upsampler = nn.PixelShuffle(upscale)

    def forward(self, x):
        out = x
        for layer in self.body:
            out = layer(out)
        out = self.upsampler(out)
        base = F.interpolate(x, scale_factor=self.upscale, mode="nearest")
        return out + base


def load_model(device):
    manifest = json.loads((ROOT / "models/manifest.json").read_text())["enhancement"]
    if (
        not MODEL_PATH.is_file()
        or hashlib.sha256(MODEL_PATH.read_bytes()).hexdigest() != manifest["sha256"]
    ):
        raise ValueError("本机缺少已校验的增强模型，请查看 models/manifest.json")
    model = SRVGGNetCompact(num_in_ch=3, num_out_ch=3, num_feat=64, num_conv=16, upscale=SCALE)
    state = torch.load(MODEL_PATH, map_location=device, weights_only=True)
    if "params_ema" in state:
        state = state["params_ema"]
    elif "params" in state:
        state = state["params"]
    model.load_state_dict(state, strict=True)
    model.eval().to(device)
    return model
