"""Bounded native Cast operations; account tokens never leave this process."""
import json
import logging
import os
from pathlib import Path
import stat
import sys
import threading
import time
import uuid

import pychromecast
from pychromecast.controllers import BaseController
from spotifywebapipython.const import SPOTIFY_DESKTOP_APP_CLIENT_ID
from spotifywebapipython.oauthcli.authclient import AuthClient
from spotifywebapipython.spotifyconnect.spotifyconnectzeroconfcastcontroller import (
    SpotifyConnectZeroconfCastController,
)

logging.basicConfig(level=logging.CRITICAL)


class Information(BaseController):
    def __init__(self):
        super().__init__("urn:x-cast:com.spotify.chromecast.secure.v1", "CC32E753")
        self.ready = threading.Event()
        self.device_id = ""

    def receive_message(self, message, data):
        if data.get("type") == "getInfoResponse":
            self.device_id = data.get("payload", {}).get("deviceID", "")
            self.ready.set()
        elif data.get("type") == "getInfoError":
            self.ready.set()
        return True


def authorization():
    directory = Path(os.environ["XDG_CONFIG_HOME"]) / "spotify-cast"
    cache = directory / "cast-authorization.json"
    if (not cache.is_file() or cache.is_symlink()
            or stat.S_IMODE(cache.stat().st_mode) != 0o600
            or stat.S_IMODE(directory.stat().st_mode) != 0o700):
        raise RuntimeError("Private native Cast authorization is missing or insecure")
    client = AuthClient(
        authorizationType="Authorization Code with PKCE",
        authorizationUrl="https://accounts.spotify.com/authorize",
        tokenUrl="https://accounts.spotify.com/api/token",
        clientId=SPOTIFY_DESKTOP_APP_CLIENT_ID,
        scope=["streaming"],
        tokenProviderId="SpotifyWebApiAuthCodePkce",
        tokenProfileId="native-cast",
        tokenStorageDir=str(directory),
        tokenStorageFile=cache.name,
    )
    try:
        if not client.IsAuthorized:
            raise RuntimeError("Authorize native Spotify Cast before playing")
        token = client.Session.token
        if token.get("expires_at", 0) < time.time() + 60:
            username = token.get("username")
            token = client.RefreshToken()
            token["username"] = username
            client.SaveToken(token)
        if not token.get("username") or "streaming" not in token.get("scope", []):
            raise RuntimeError("Native Cast authorization lacks account identity or streaming scope")
        return token
    finally:
        client.Session.close()
        cache.chmod(0o600)


def execute(request):
    target = request["target"]
    cast = pychromecast.get_chromecast_from_host(
        (target["ip"], 8009, uuid.UUID(target["id"]), target["model"], target["name"])
    )
    try:
        cast.wait(timeout=5)
        action = request["action"]
        device_id = ""
        if action == "ensure":
            token = authorization()
            controller = SpotifyConnectZeroconfCastController(
                cast, accessToken=token["access_token"], expiresAt=token["expires_at"],
                spotifyConnectLoginId=token["username"],
            )
            cast.register_handler(controller)
            controller.launch_app(timeout=12)
            device_id = controller.deviceId or ""
            if not device_id:
                raise RuntimeError("Cast receiver did not confirm Spotify authorization")
        elif action in ("volume", "mute"):
            if action == "volume":
                value = request["value"]
                if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 100:
                    raise ValueError("Invalid Cast volume")
                cast.set_volume(value / 100)
            else:
                if not isinstance(request["value"], bool):
                    raise ValueError("Invalid Cast mute")
                cast.set_volume_muted(request["value"])
            for _ in range(4):
                ready = threading.Event()
                cast.socket_client.receiver_controller.update_status(
                    callback_function=lambda *args: ready.set()
                )
                if not ready.wait(2):
                    raise RuntimeError("Cast receiver status timed out")
                confirmed = (round(cast.status.volume_level * 100) == request["value"]
                             if action == "volume"
                             else cast.status.volume_muted == request["value"])
                if confirmed:
                    break
                time.sleep(0.2)
            else:
                raise RuntimeError("Cast receiver did not confirm the requested change")
        elif action != "status":
            raise ValueError("Invalid native Cast action")
        if not device_id and cast.status.app_id == "CC32E753":
            info = Information()
            cast.register_handler(info)
            info.send_message({"type": "getInfo", "payload": {
                "brandDisplayName": "Google", "modelDisplayName": target["model"],
                "remoteName": target["name"], "deviceID": target["id"],
                "deviceAPI_isGroup": False,
            }})
            if not info.ready.wait(4):
                raise RuntimeError("Cast Spotify status timed out")
            device_id = info.device_id
        return {"spotifyDeviceId": device_id,
                "volume": round(cast.status.volume_level * 100),
                "muted": cast.status.volume_muted}
    finally:
        cast.disconnect()


if __name__ == "__main__":
    try:
        print(json.dumps(execute(json.loads(sys.argv[1]))), flush=True)
    except Exception:
        # Libraries may include bearer tokens in exception details.
        print("Native Cast request failed; check receiver connectivity and private authorization.",
              file=sys.stderr, flush=True)
        sys.exit(1)
