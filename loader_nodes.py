# -*- coding: utf-8 -*-
"""Media loader nodes: Image List Loader (GUI) and Load Video (trim & downscale)."""

from __future__ import annotations

import json
import os
from typing import List

import numpy as np
import torch
from PIL import Image, ImageOps

import comfy.utils
import folder_paths
from comfy_api.latest import InputImpl, Types, io

from . import video_trim


# --------------------------------------------------------------------------- #
# Image List Loader (GUI)
# --------------------------------------------------------------------------- #

def _parse_names(images) -> List[str]:
    """The file names the panel (web/image_list_loader.js) stored: a JSON array of input-directory paths."""
    if isinstance(images, (list, tuple)):
        value = images
    else:
        text = str(images or "").strip()
        if not text:
            return []
        try:
            value = json.loads(text)
        except ValueError:
            # Hand-written: one file per line.
            value = text.splitlines()
    if not isinstance(value, (list, tuple)):
        return []
    return [str(v).strip() for v in value if isinstance(v, str) and v.strip()]


def _load_image(name: str) -> torch.Tensor:
    path = folder_paths.get_annotated_filepath(name)
    with Image.open(path) as img:
        img = ImageOps.exif_transpose(img)   # as the browser shows it
        rgb = np.asarray(img.convert("RGB"), dtype=np.float32) / 255.0
    return torch.from_numpy(rgb)[None]


class ImageListLoader(io.ComfyNode):
    @classmethod
    def define_schema(cls) -> io.Schema:
        return io.Schema(
            node_id="LenientAutoStitch_ImageListLoader",
            display_name="Image List Loader (GUI)",
            category="Lenient Auto Stitch",
            description="Collects several images in one node: upload or drop image files onto it, see them as thumbnails, "
                        "drag to reorder, remove them one by one. Outputs them in the shown order as an image list or as one batch.",
            search_aliases=["load images", "multiple images", "image batch", "image sequence"],
            inputs=[
                io.String.Input("images", default="[]",
                                tooltip="The registered images as a JSON array of file names in the ComfyUI input directory. "
                                        "Managed by the node's panel."),
                io.Combo.Input("output_mode", options=["list", "batch"], default="list",
                               tooltip="list: one image per list item, each at its own size (a node that is not list-aware runs "
                                       "once per image). batch: a single batch of all images; images whose size differs from the "
                                       "first one are resized to it (center crop)."),
            ],
            outputs=[
                io.Image.Output(display_name="images", is_output_list=True,
                                tooltip="The images in the order shown in the panel."),
                io.Int.Output(display_name="count", tooltip="Number of images."),
            ],
        )

    @classmethod
    def execute(cls, images="[]", output_mode="list") -> io.NodeOutput:
        names = _parse_names(images)
        if not names:
            raise ValueError("No images registered. Upload or drop image files onto the node.")
        loaded = [_load_image(n) for n in names]
        if output_mode == "batch":
            h, w = loaded[0].shape[1:3]
            same = [t if tuple(t.shape[1:3]) == (h, w)
                    else comfy.utils.common_upscale(t.movedim(-1, 1), w, h, "lanczos", "center").movedim(1, -1).clamp(0.0, 1.0)
                    for t in loaded]
            loaded = [torch.cat(same, dim=0)]
        return io.NodeOutput(loaded, len(names))

    @classmethod
    def fingerprint_inputs(cls, images="[]", output_mode="list"):
        parts = [output_mode]
        for n in _parse_names(images):
            try:
                parts.append(f"{n}:{os.path.getmtime(folder_paths.get_annotated_filepath(n))}")
            except OSError:
                parts.append(f"{n}:missing")
        return "|".join(parts)

    @classmethod
    def validate_inputs(cls, images="[]", output_mode="list"):
        for n in _parse_names(images):
            if not folder_paths.exists_annotated_filepath(n):
                return f"Image file not found in the input directory: {n}"
        return True


# --------------------------------------------------------------------------- #
# Load Video (trim & downscale)
# --------------------------------------------------------------------------- #

_VIDEO_EXTENSIONS = (".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".wmv", ".flv", ".ts", ".mts", ".m2ts", ".mpg", ".mpeg", ".gif")


def _list_video_files() -> List[str]:
    input_dir = folder_paths.get_input_directory()
    try:
        names = [f for f in os.listdir(input_dir) if os.path.isfile(os.path.join(input_dir, f))]
    except OSError:
        return []
    try:
        files = set(folder_paths.filter_files_content_types(names, ["video"]))
    except Exception:
        files = set()
    # The MIME table does not know every container; the extension list catches the rest.
    files.update(f for f in names if f.lower().endswith(_VIDEO_EXTENSIONS))
    return sorted(files)


class LoadVideoTrim(io.ComfyNode):
    @classmethod
    def define_schema(cls) -> io.Schema:
        return io.Schema(
            node_id="LenientAutoStitch_LoadVideo",
            display_name="Load Video (trim & downscale)",
            category="Lenient Auto Stitch",
            description="Loads a video, optionally only a time window of it and / or scaled down. Only the window is decoded and "
                        "frames are scaled as they are decoded, so a long or large file costs what the result costs. "
                        "The 'Trim / downscale…' button opens an editor with a preview and a timeline.",
            search_aliases=["load video", "trim video", "cut video", "resize video"],
            inputs=[
                io.Combo.Input("file", options=_list_video_files(), upload=io.UploadType.video,
                               tooltip="Video file in the ComfyUI input directory."),
                io.Float.Input("start_time", default=0.0, min=0.0, max=1_000_000.0, step=0.01,
                               tooltip="Start of the window in seconds."),
                io.Float.Input("end_time", default=0.0, min=0.0, max=1_000_000.0, step=0.01,
                               tooltip="End of the window in seconds. 0 = the end of the video."),
                io.Int.Input("max_side", default=0, min=0, max=video_trim.MAX_SCALE_SIDE, step=2,
                             tooltip="Scale frames down so that their long side is at most this many pixels "
                                     f"(at least {video_trim.MIN_SCALE_SIDE}). 0 = original size. A video that is already "
                                     "within the limit is left as it is; frames are never enlarged."),
            ],
            outputs=[
                io.Video.Output(display_name="video", tooltip="The window as a video, with its audio."),
                io.Image.Output(display_name="images", tooltip="The frames of the window as an image batch."),
                io.Audio.Output(display_name="audio", tooltip="The audio of the window (empty if the file has no audio track)."),
                io.Float.Output(display_name="fps", tooltip="Frame rate of the video."),
            ],
        )

    @classmethod
    def execute(cls, file, start_time=0.0, end_time=0.0, max_side=0) -> io.NodeOutput:
        path = folder_paths.get_annotated_filepath(file)
        try:
            comp = video_trim.video_components(InputImpl.VideoFromFile, path, start_time, end_time, max_side)
        except ValueError as exc:
            raise ValueError(f"Load Video (trim & downscale): {os.path.basename(path)}: {exc}") from exc
        video = InputImpl.VideoFromComponents(
            Types.VideoComponents(images=comp.images, audio=comp.audio, frame_rate=comp.frame_rate))
        return io.NodeOutput(video, comp.images, comp.audio, float(comp.frame_rate))

    @classmethod
    def fingerprint_inputs(cls, file, start_time=0.0, end_time=0.0, max_side=0):
        path = folder_paths.get_annotated_filepath(file)
        return f"{os.path.getmtime(path)}|{start_time}|{end_time}|{max_side}"

    @classmethod
    def validate_inputs(cls, file, start_time=0.0, end_time=0.0, max_side=0):
        if not file:
            return "No video file selected"
        if not folder_paths.exists_annotated_filepath(file):
            return f"Invalid video file: {file}"
        if end_time and end_time <= start_time:
            return "end_time must be after start_time (or 0 for the end of the video)"
        return True


NODES = [ImageListLoader, LoadVideoTrim]
