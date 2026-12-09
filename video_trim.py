# -*- coding: utf-8 -*-
"""
A video cut down to a time window and / or scaled down while it is decoded.

Ported from ComfyUI-MiniMaxH3-Easy's media_trim.py (the Media Loader's trim /
downscale editor), without the limit on the window's length.

Seconds, not frames: the editor (web/load_video_trim.js) previews the file in a
<video> element, which knows time and not the frame rate. `max_side` is the
longest side in pixels that the frames may have; a video that is already smaller
is left alone.
"""

from __future__ import annotations

import dataclasses
import logging

import numpy as np
import torch

MIN_SCALE_SIDE = 64
MAX_SCALE_SIDE = 8192


def scaled_size(width: int, height: int, max_side: int | None) -> tuple[int, int]:
    """`(width, height)` of a frame held to `max_side`. Never larger than it was.

    Both sides come out even, which every video encoder downstream wants.
    Mirrored in the editor (`scaledSize`) for the size it announces.
    """
    longest = max(width, height)
    if not max_side or longest <= max_side:
        return width, height
    ratio = max_side / longest

    def even(side: int) -> int:
        return max(2, int(round(side * ratio / 2)) * 2)

    return even(width), even(height)


def _shrink_frame(img, max_side: int):
    """One decoded frame (H, W, C: float, or 8 bit) held to `max_side`."""
    if not isinstance(img, np.ndarray) or img.ndim != 3:
        return img
    if img.dtype != np.uint8 and img.dtype.kind != "f":
        return img
    height, width = img.shape[:2]
    new_width, new_height = scaled_size(width, height, max_side)
    if (new_width, new_height) == (width, height):
        return img
    frame = torch.from_numpy(np.ascontiguousarray(img)).permute(2, 0, 1).unsqueeze(0)
    # "area" averages the pixels each new one covers: no ringing, and nothing
    # leaves the range the frame came in.
    small = torch.nn.functional.interpolate(frame.float(), size=(new_height, new_width), mode="area")
    if img.dtype == np.uint8:
        small = small.round().clamp(0, 255)
    return small.squeeze(0).permute(1, 2, 0).to(frame.dtype).contiguous().numpy()


def _shrinking(video_from_file, max_side: int):
    """`video_from_file`, with every frame shrunk the moment it is decoded.

    ComfyUI collects a video as one float tensor of all its frames; a minute of
    4K is far more memory than anyone has, whatever the frames are resized to
    afterwards. `_decode_frames` is the generator its `get_components` drains,
    one array per frame, already rotated the way the file is displayed - so
    wrapping it keeps everything ComfyUI does to decode exactly and holds one
    full-size frame at a time.

    It is a private method. Where a ComfyUI does not have it, or yields
    something else from it, this class changes nothing and `video_components`
    resizes the finished tensor instead: the result is the same, only the
    memory is not saved.
    """

    class _ShrinkingVideo(video_from_file):
        def _decode_frames(self, *args, **kwargs):
            for img in super()._decode_frames(*args, **kwargs):
                yield _shrink_frame(img, max_side)

    return _ShrinkingVideo


def _shrink_components(components, max_side: int, name: str):
    """`components` with frames no larger than `max_side`, whoever resized them."""
    images = components.images
    if not isinstance(images, torch.Tensor) or images.ndim != 4:
        return components
    count, height, width, channels = images.shape
    new_width, new_height = scaled_size(width, height, max_side)
    if (new_width, new_height) != (width, height):
        logging.warning(
            "Lenient Auto Stitch: %s was decoded at %dx%d and scaled to %dx%d afterwards; this ComfyUI's "
            "video decoder could not be wrapped, so the downscale saved no memory while decoding.",
            name, width, height, new_width, new_height,
        )
        small = torch.empty((count, new_height, new_width, channels), dtype=torch.float32)
        for begin in range(0, count, 8):
            chunk = images[begin:begin + 8].to(dtype=torch.float32).permute(0, 3, 1, 2)
            chunk = torch.nn.functional.interpolate(chunk, size=(new_height, new_width), mode="area")
            small[begin:begin + 8] = chunk.permute(0, 2, 3, 1)
        images = small
    changes = {"images": images}
    # The alpha planes were collected inside ComfyUI's decoder at the file's
    # size; a plane of another size than its frame is not handed on.
    alpha = getattr(components, "alpha", None)
    if alpha is not None and tuple(alpha.shape[1:3]) != tuple(images.shape[1:3]):
        changes["alpha"] = None
    if len(changes) == 1 and images is components.images:
        return components
    try:
        return dataclasses.replace(components, **changes)
    except TypeError:
        for key, value in changes.items():
            setattr(components, key, value)
        return components


def video_components(video_from_file, path: str, start: float = 0.0, end: float = 0.0, max_side: int = 0):
    """What `VideoFromFile(path).get_components()` gives, for the window
    `start`..`end` seconds only (`end` 0 = the end of the file) and with frames
    no larger than `max_side` (0 = as the file is).

    ComfyUI seeks to the window and stops decoding at its end, and cuts the
    audio to match, so a long file costs what the window costs.
    """
    start = max(0.0, float(start))
    end = max(0.0, float(end))
    if end and end <= start:
        raise ValueError(f"end_time ({end:g} s) must be after start_time ({start:g} s), or 0 for the end of the video")
    max_side = int(max_side or 0)
    if max_side:
        max_side = min(max(max_side, MIN_SCALE_SIDE), MAX_SCALE_SIDE)
    source = _shrinking(video_from_file, max_side) if max_side else video_from_file
    if not start and not end:
        components = source(path).get_components()
    else:
        try:
            video = source(path, start_time=start, duration=(end - start) if end else 0)
        except TypeError as exc:
            raise ValueError(
                "this ComfyUI is too old to load part of a video (VideoFromFile has no "
                "start_time); update ComfyUI or clear the trim"
            ) from exc
        components = video.get_components()
    if getattr(components.images, "shape", (0,))[0] < 1:
        raise ValueError(f"no frames between {start:g} s and {f'{end:g} s' if end else 'the end'}: "
                         "the trim window is past the end of the video")
    if max_side:
        components = _shrink_components(components, max_side, path.replace("\\", "/").rsplit("/", 1)[-1])
    return components
