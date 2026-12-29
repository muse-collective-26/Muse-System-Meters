import logging

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}
WEB_DIRECTORY = "./js"

try:
    from aiohttp import web
    from server import PromptServer
    from . import muse_system_meters
    muse_system_meters.register(PromptServer.instance.routes, web, "/muse_meters", PromptServer.instance)
except Exception as error:
    logging.warning("[Muse System Meters] not loaded: %s", error)

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
