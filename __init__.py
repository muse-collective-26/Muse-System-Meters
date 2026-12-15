"""[2026-12-15] Muse System Meters - CPU / RAM / GPU / VRAM / Temp meters on ComfyUI's top bar (Muse Collective).
No nodes: it adds a small web route for the readings and the top-bar meters (js/)."""
import logging

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}
WEB_DIRECTORY = "./js"

try:
    from aiohttp import web
    from server import PromptServer
    from . import muse_system_meters
    muse_system_meters.register(PromptServer.instance.routes, web, "/muse_meters")
except Exception as error:  # never stop ComfyUI from starting
    logging.warning("[Muse System Meters] not loaded: %s", error)

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
