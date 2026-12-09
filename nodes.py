# -*- coding: utf-8 -*-
"""Lenient Auto Stitch: 動画 / 画像列からの背景再構成（panorama_recon.py の移植）の ComfyUI ノード。"""

from __future__ import annotations

from typing import List

import numpy as np
import torch

from comfy_api.latest import ComfyExtension, io

from . import loader_nodes, recon
from .wavelet_denoise import denoise_rgb


def _one(v, default=None):
    """is_input_list=True では全入力がリストで届く。ウィジェット値は先頭を使う。"""
    if isinstance(v, (list, tuple)):
        return v[0] if len(v) else default
    return default if v is None else v


def _to_u8(frame: torch.Tensor) -> np.ndarray:
    """(H, W, C) float 0..1 → RGB uint8 (H, W, 3)。"""
    if frame.shape[-1] == 1:
        frame = frame.expand(-1, -1, 3)
    f = frame[..., :3].clamp(0.0, 1.0) * 255.0 + 0.5
    return np.ascontiguousarray(f.to(torch.uint8).cpu().numpy())


class LenientAutoStitch(io.ComfyNode):
    @classmethod
    def define_schema(cls) -> io.Schema:
        return io.Schema(
            node_id="LenientAutoStitch",
            display_name="Lenient Auto Stitch",
            category="Lenient Auto Stitch",
            description="Reconstructs a single background image from a scrolling / panning video or image sequence. "
                        "All frames are aligned globally (sub-pixel, no accumulated drift) and merged with a temporal median, "
                        "which removes moving text, sparkles and static overlays. Connect either images or video.",
            search_aliases=["stitch", "panorama", "scroll", "background reconstruction"],
            is_input_list=True,
            inputs=[
                io.Image.Input("images", optional=True,
                               tooltip="Image batch or image list (sizes may differ). Treated as consecutive frames in the given order."),
                io.Video.Input("video", optional=True, tooltip="Video. Takes priority over images when both are connected."),
                io.Int.Input("frame_step", default=1, min=1, max=1000,
                             tooltip="Frame interval: 1 uses every frame, 2 every 2nd frame, 3 every 3rd, and so on. "
                                     "Raise it for slow scrolls or to save time and memory."),
                io.Int.Input("max_frames", default=0, min=0, max=100000,
                             tooltip="Maximum number of frames to use after applying frame_step. 0 = no limit."),
                io.Boolean.Input("static_overlay_mask", default=True,
                                 tooltip="Automatically detect pixels that stay fixed on screen while the background moves "
                                         "(credits, logos, subtitles, UI) and exclude them from both alignment and merging. "
                                         "Turn off if a very slow scroll causes too much of the frame to be masked."),
                io.Boolean.Input("live_action", default=False,
                                 tooltip="Preset for live-action footage: homography motion model, automatic cylindrical projection "
                                         "for long pans, lens distortion search, blurred / blended frame rejection, deinterlacing, "
                                         "exposure correction and moving-object rejection."),
                io.Combo.Input("model", options=["auto", "translation", "scale", "similarity", "homography"], default="auto",
                               tooltip="Motion model. translation: pan / scroll only, scale: + zoom, similarity: + rotation, "
                                       "homography: full perspective (camera rotation). auto = scale (homography with live_action)."),
                io.Combo.Input("exposure", options=["auto", "on", "off"], default="auto",
                               tooltip="Estimate and correct brightness differences between frames from their overlaps. "
                                       "auto: on for image input, off for video input (always on with live_action)."),
                io.String.Input("canvas_scale", default="auto",
                                tooltip="Output scale. auto = the most zoomed-in frame is rendered at 1:1. "
                                        "Or a number relative to the first frame (1 = first frame at 1:1, 0.5 = half size)."),
                io.Combo.Input("hole_fill", options=["inpaint", "blur", "none"], default="inpaint",
                               tooltip="How to fill pixels that were never seen without an overlay. "
                                       "inpaint: push-pull interpolation from the surroundings, blur: blurred values, none: leave as is."),
                io.Boolean.Input("denoise", default=False,
                                 tooltip="Apply an a-trous wavelet denoise to the result. Removes fine grain and JPEG / video "
                                         "compression noise while keeping line art and edges (tuned for anime-style images)."),
                io.Combo.Input("device", options=["auto", "cuda", "cpu"], default="auto",
                               tooltip="Computation device. auto = the device ComfyUI is using. CPU is much slower but gives the same result."),
            ],
            outputs=[
                io.Image.Output(display_name="image",
                                tooltip="Reconstructed image: per pixel, the average of the sharpest samples that agree with the temporal median."),
            ],
        )

    @classmethod
    def execute(cls, images=None, video=None, frame_step=1, max_frames=0, static_overlay_mask=True, live_action=False,
                model="auto", exposure="auto", canvas_scale="auto", hole_fill="inpaint", denoise=False, device="auto") -> io.NodeOutput:
        video = _one(video)
        frame_step, max_frames = max(1, int(_one(frame_step, 1))), int(_one(max_frames, 0))
        live, model, exposure = bool(_one(live_action, False)), _one(model, "auto"), _one(exposure, "auto")
        canvas_scale = str(_one(canvas_scale, "auto")).strip().lower() or "auto"
        if canvas_scale != "auto":
            try:
                ok = float(canvas_scale) > 0
            except ValueError:
                ok = False
            if not ok:
                raise ValueError(f"canvas_scale must be 'auto' or a positive number, got '{canvas_scale}'")

        if video is not None:
            src: List[torch.Tensor] = [video.get_components().images]
        elif images:
            src = [t if t.ndim == 4 else t[None] for t in (images if isinstance(images, (list, tuple)) else [images])]
        else:
            raise ValueError("Connect either images or video")

        counts = [int(t.shape[0]) for t in src]
        idx = list(range(0, sum(counts), frame_step))
        if max_frames > 0:
            idx = idx[:max_frames]
        frames: List[np.ndarray] = []
        for g in idx:
            for t, c in zip(src, counts):   # 通し番号 → (テンソル, バッチ内番号)
                if g < c:
                    frames.append(_to_u8(t[g]))
                    break
                g -= c
        del src

        opts = recon.Options(
            live_action=live,
            model=None if model == "auto" else model,
            static_mask=bool(_one(static_overlay_mask, True)),
            exposure=exposure == "on" or (exposure == "auto" and (live or video is None)),
            canvas_scale=canvas_scale,
            hole_fill=_one(hole_fill, "inpaint"),
        )
        device = _one(device, "auto")
        if device == "auto":
            import comfy.model_management
            dev = comfy.model_management.get_torch_device()
        else:
            dev = torch.device(device)
        out = recon.reconstruct(frames, opts, dev)
        if _one(denoise, False):
            out = denoise_rgb(out, thr=8.0)   # CLI の --denoise 8 相当
        return io.NodeOutput(torch.from_numpy(out.astype(np.float32) / 255.0)[None])


class LenientAutoStitchExtension(ComfyExtension):
    async def get_node_list(self) -> list[type[io.ComfyNode]]:
        return [LenientAutoStitch, *loader_nodes.NODES]


async def comfy_entrypoint() -> LenientAutoStitchExtension:
    return LenientAutoStitchExtension()
