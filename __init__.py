from .loader_nodes import ImageListLoader, LoadVideoTrim
from .nodes import LenientAutoStitch, comfy_entrypoint

# Written out statically so that crawlers (ComfyUI Manager, Comfy Registry) can read the node list
# without importing the pack. Keep in sync with the node_id / display_name in each node's schema.
# ComfyUI uses these mappings when present and falls back to comfy_entrypoint otherwise.
NODE_CLASS_MAPPINGS = {
    "LenientAutoStitch": LenientAutoStitch,
    "LenientAutoStitch_ImageListLoader": ImageListLoader,
    "LenientAutoStitch_LoadVideo": LoadVideoTrim,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "LenientAutoStitch": "Lenient Auto Stitch",
    "LenientAutoStitch_ImageListLoader": "Image List Loader (GUI)",
    "LenientAutoStitch_LoadVideo": "Load Video (trim & downscale)",
}

WEB_DIRECTORY = "./web"

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY", "comfy_entrypoint"]
