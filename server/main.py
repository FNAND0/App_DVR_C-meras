import asyncio
import ipaddress
import json
import logging
import os
import re
import shutil
import sqlite3
import sys
import urllib.parse
from contextlib import asynccontextmanager, contextmanager, suppress
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo

import httpx
import websockets
from fastapi import FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field, field_validator

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))
logger = logging.getLogger("corujao")

ROOT = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.getenv("NVR_DATA_DIR", ROOT / "data"))
DB_PATH = Path(os.getenv("NVR_DB_PATH", DATA_DIR / "nvr.sqlite3"))
RECORDINGS_DIR = Path(os.getenv("NVR_RECORDINGS_DIR", DATA_DIR / "recordings"))
GO2RTC_API_URL = os.getenv("GO2RTC_API_URL", "http://127.0.0.1:1984").rstrip("/")
GO2RTC_RTSP_URL = os.getenv("GO2RTC_RTSP_URL", "rtsp://127.0.0.1:8554").rstrip("/")
SEGMENT_SECONDS = max(60, int(os.getenv("SEGMENT_SECONDS", "300")))
MANAUS = ZoneInfo("America/Manaus")
class CameraInput(BaseModel):
    name: str = Field(min_length=1, max_length=48)
    ip: str
    port: int = Field(default=554, ge=1, le=65535)
    path: str = Field(default="/live/ch0", min_length=1, max_length=512)
    username: str = Field(default="", max_length=128)
    password: str = Field(default="", max_length=256)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Informe um nome para a câmera.")
        return value

    @field_validator("ip")
    @classmethod
    def validate_private_ip(cls, value: str) -> str:
        try:
            address = ipaddress.ip_address(value.strip())
        except ValueError as exc:
            raise ValueError("Informe um endereço IPv4 ou IPv6 válido.") from exc
        if not address.is_private or address.is_loopback or address.is_link_local:
            raise ValueError("A câmera deve usar um endereço IP privado da rede local.")
        return str(address)

    @field_validator("path")
    @classmethod
    def validate_rtsp_path(cls, value: str) -> str:
        value = value.strip()
        if not value.startswith("/") or any(character in value for character in "\r\n#") or "://" in value:
            raise ValueError("O caminho RTSP deve começar com / e não pode conter uma URL completa.")
        return value


class SettingsInput(BaseModel):
    retention_days: int = Field(ge=1, le=90)


class CameraTestInput(CameraInput):
    camera_id: str | None = None


class EventInput(BaseModel):
    camera_id: str = Field(min_length=1, max_length=64)
    kind: str = Field(min_length=1, max_length=40)
    message: str = Field(min_length=1, max_length=240)


def db_connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DB_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


@contextmanager
def db_session():
    connection = db_connect()
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def init_db() -> None:
    os.umask(0o077)
    with db_session() as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS cameras (
                id TEXT PRIMARY KEY,
                stream_key TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                ip TEXT NOT NULL,
                port INTEGER NOT NULL,
                path TEXT NOT NULL,
                username TEXT NOT NULL DEFAULT '',
                password TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS events (
                id TEXT PRIMARY KEY,
                camera_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                message TEXT NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY(camera_id) REFERENCES cameras(id) ON DELETE CASCADE
            );
            """
        )
        connection.execute(
            "INSERT OR IGNORE INTO settings(key, value) VALUES('retention_days', '7')"
        )
        seeded = connection.execute("SELECT value FROM settings WHERE key='initial_camera_seeded'").fetchone()
        if not seeded or seeded["value"] != "1":
            count = connection.execute("SELECT COUNT(*) FROM cameras").fetchone()[0]
            if count == 0:
                now = datetime.now(timezone.utc).isoformat()
                connection.execute(
                    """INSERT INTO cameras
                       (id, stream_key, name, ip, port, path, username, password, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        "sala",
                        "sala",
                        "Sala",
                        os.getenv("CAMERA_IP", "192.168.0.2"),
                        int(os.getenv("CAMERA_PORT", "554")),
                        os.getenv("CAMERA_RTSP_PATH", "/live/ch0"),
                        os.getenv("CAMERA_USER", ""),
                        os.getenv("CAMERA_PASSWORD", ""),
                        now,
                        now,
                    ),
                )
            connection.execute(
                "INSERT INTO settings(key, value) VALUES('initial_camera_seeded', '1') ON CONFLICT(key) DO UPDATE SET value='1'"
            )
    os.chmod(DB_PATH, 0o600)


def get_camera_rows() -> list[dict]:
    with db_session() as connection:
        return [dict(row) for row in connection.execute("SELECT * FROM cameras ORDER BY name COLLATE NOCASE")]


def find_camera(camera_id: str) -> dict | None:
    with db_session() as connection:
        row = connection.execute("SELECT * FROM cameras WHERE id = ?", (camera_id,)).fetchone()
        return dict(row) if row else None


def public_camera(camera: dict, **extra) -> dict:
    result = {key: camera[key] for key in ("id", "stream_key", "name", "ip", "port", "path", "enabled")}
    result["has_username"] = bool(camera.get("username"))
    result["has_password"] = bool(camera.get("password"))
    result.update(extra)
    return result


def rtsp_url(camera: dict) -> str:
    host = camera["ip"]
    if ipaddress.ip_address(host).version == 6:
        host = f"[{host}]"
    try:
        if ipaddress.ip_address(host).version == 6:
            host = f"[{host}]"
    except ValueError:
        pass
    username = urllib.parse.quote(camera.get("username", ""), safe="")
    password = urllib.parse.quote(camera.get("password", ""), safe="")
    auth = f"{username}:{password}@" if username or password else ""
    return f"rtsp://{auth}{host}:{camera['port']}{camera['path']}"


async def relay_request(method: str, path: str, *, params: dict | None = None, timeout: float = 5) -> httpx.Response:
    async with httpx.AsyncClient(timeout=timeout) as client:
        response = await client.request(method, f"{GO2RTC_API_URL}{path}", params=params)
        response.raise_for_status()
        return response


async def configure_stream(camera: dict, create: bool = False) -> tuple[bool, str | None]:
    try:
        await relay_request(
            "PUT" if create else "PATCH",
            "/api/streams",
            params={"name": camera["stream_key"], "src": rtsp_url(camera)},
        )
        return True, None
    except httpx.HTTPStatusError as exc:
        message = f"go2rtc respondeu HTTP {exc.response.status_code} ao configurar o stream."
        logger.warning("%s camera=%s", message, camera["id"])
        return False, message
    except httpx.RequestError as exc:
        message = f"go2rtc indisponível: {exc.__class__.__name__}."
        logger.warning("%s camera=%s", message, camera["id"])
        return False, message


async def ensure_relay_streams() -> None:
    try:
        response = await relay_request("GET", "/api/streams")
        known_streams = response.json()
        if not isinstance(known_streams, dict):
            raise ValueError("Resposta de streams inválida.")
    except (httpx.HTTPError, json.JSONDecodeError, ValueError) as exc:
        logger.warning("Não foi possível reconciliar streams com go2rtc: %s", exc)
        return
    for camera in get_camera_rows():
        if camera["enabled"] and camera["stream_key"] not in known_streams:
            await configure_stream(camera, create=True)


async def check_camera_tcp(camera: dict) -> bool:
    try:
        _, writer = await asyncio.wait_for(
            asyncio.open_connection(camera["ip"], camera["port"]), timeout=2
        )
    except (OSError, asyncio.TimeoutError, TimeoutError):
        return False
    writer.close()
    with suppress(OSError):
        await writer.wait_closed()
    return True


async def probe_rtsp_media(camera: dict) -> dict | None:
    if not shutil.which("ffprobe"):
        return None
    command = [
        "ffprobe", "-v", "error", "-rtsp_transport", "tcp",
        "-show_entries", "stream=codec_type", "-of", "json", rtsp_url(camera),
    ]
    try:
        process = await asyncio.create_subprocess_exec(
            *command,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except OSError:
        logger.exception("Não foi possível iniciar ffprobe para testar RTSP.")
        return None
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=8)
    except asyncio.TimeoutError:
        process.kill()
        await process.wait()
        return {"ok": False, "code": "rtsp_timeout", "message": "RTSP conectou, mas o fluxo não respondeu em 8 segundos.", "tcp_ok": True}
    details = stderr.decode("utf-8", "replace").lower()
    if process.returncode == 0:
        try:
            streams = json.loads(stdout).get("streams", [])
        except json.JSONDecodeError:
            streams = []
        if any(stream.get("codec_type") == "video" for stream in streams):
            return {"ok": True, "code": "connected", "message": "Conexão TCP, autenticação RTSP e vídeo confirmados.", "tcp_ok": True}
        return {"ok": False, "code": "no_video", "message": "O RTSP respondeu, mas não anunciou uma faixa de vídeo.", "tcp_ok": True}
    if "401" in details or "unauthorized" in details:
        return {"ok": False, "code": "authentication_failed", "message": "Autenticação RTSP recusada. Confira usuário e senha locais.", "tcp_ok": True}
    if "404" in details or "not found" in details:
        return {"ok": False, "code": "path_not_found", "message": "O caminho RTSP não foi encontrado pela câmera.", "tcp_ok": True}
    return {"ok": False, "code": "rtsp_error", "message": "RTSP abriu, mas ffprobe não conseguiu ler o vídeo. Confira caminho, codec e credenciais.", "tcp_ok": True}


async def test_rtsp(camera: dict) -> dict:
    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(camera["ip"], camera["port"]), timeout=3
        )
    except (asyncio.TimeoutError, TimeoutError):
        return {"ok": False, "code": "timeout", "message": "Tempo esgotado ao conectar à câmera.", "tcp_ok": False}
    except OSError as exc:
        return {
            "ok": False,
            "code": "tcp_error",
            "message": f"Não foi possível abrir TCP na porta {camera['port']}: {exc.strerror or exc.__class__.__name__}.",
            "tcp_ok": False,
        }

    try:
        host = camera["ip"]
        request = (
            f"OPTIONS rtsp://{host}:{camera['port']}{camera['path']} RTSP/1.0\r\n"
            "CSeq: 1\r\nUser-Agent: Corujao-NVR\r\n\r\n"
        )
        writer.write(request.encode("ascii", "ignore"))
        await writer.drain()
        response = await asyncio.wait_for(reader.readline(), timeout=3)
        status = response.decode("latin-1", "replace").strip()
        match = re.search(r"\s(\d{3})(?:\s|$)", status)
        if not match:
            return {"ok": False, "code": "invalid_rtsp", "message": "A porta respondeu, mas não retornou uma resposta RTSP válida."}
        code = int(match.group(1))
        if code == 401:
            probe = await probe_rtsp_media(camera)
            return probe or {"ok": False, "code": "authentication_required", "message": "RTSP exige autenticação. ffprobe indisponível para validar as credenciais.", "tcp_ok": True}
        if code == 404:
            return {"ok": False, "code": "path_not_found", "message": "A câmera respondeu, mas o caminho RTSP não foi encontrado.", "tcp_ok": True}
        if code == 200:
            probe = await probe_rtsp_media(camera)
            return probe or {"ok": True, "code": "connected", "message": "Conexão TCP e resposta RTSP recebidas.", "tcp_ok": True}
        return {"ok": False, "code": f"rtsp_{code}", "message": f"A câmera respondeu RTSP {code}: {status}.", "tcp_ok": True}
    except (asyncio.TimeoutError, TimeoutError):
        return {"ok": False, "code": "rtsp_timeout", "message": "TCP abriu, mas a câmera não respondeu ao RTSP a tempo.", "tcp_ok": True}
    finally:
        writer.close()
        with suppress(OSError):
            await writer.wait_closed()


def get_settings() -> dict:
    with db_session() as connection:
        row = connection.execute("SELECT value FROM settings WHERE key='retention_days'").fetchone()
    return {"retention_days": int(row["value"]) if row else 7}


class RecordingManager:
    def __init__(self) -> None:
        self.processes: dict[str, tuple[tuple, asyncio.subprocess.Process]] = {}

    async def run(self) -> None:
        prune_at = 0.0
        while True:
            cameras = [camera for camera in get_camera_rows() if camera["enabled"]]
            desired = {
                camera["id"]: (
                    camera["stream_key"],
                    camera["name"],
                    camera["ip"],
                    camera["port"],
                    camera["path"],
                    camera["username"],
                    camera["password"],
                )
                for camera in cameras
            }
            for camera_id, (config, process) in list(self.processes.items()):
                if camera_id not in desired or config != desired[camera_id] or process.returncode is not None:
                    await self._stop(camera_id, process)
                    if process.returncode is not None:
                        logger.warning("FFmpeg encerrou a gravação da câmera %s (código %s).", camera_id, process.returncode)
            for camera in cameras:
                config = desired[camera["id"]]
                if camera["id"] not in self.processes and shutil.which("ffmpeg"):
                    await self._start(camera, config)
            if asyncio.get_running_loop().time() >= prune_at:
                self.prune()
                prune_at = asyncio.get_running_loop().time() + 300
            await asyncio.sleep(10)

    async def _start(self, camera: dict, config: tuple) -> None:
        directory = RECORDINGS_DIR / camera["id"]
        directory.mkdir(parents=True, exist_ok=True)
        output = str(directory / f"{camera['id']}_%Y%m%d_%H%M%S.mp4")
        command = [
            "ffmpeg", "-hide_banner", "-loglevel", "warning", "-rtsp_transport", "tcp",
            "-i", f"{GO2RTC_RTSP_URL}/{camera['stream_key']}", "-map", "0:v:0",
            "-an", "-c:v", "copy", "-f", "segment", "-segment_time", str(SEGMENT_SECONDS),
            "-reset_timestamps", "1", "-strftime", "1", "-segment_format", "mp4",
            "-segment_format_options", "movflags=+faststart", output,
        ]
        try:
            process = await asyncio.create_subprocess_exec(
                *command,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
            )
        except OSError:
            logger.exception("Não foi possível iniciar FFmpeg para câmera %s.", camera["id"])
            return
        self.processes[camera["id"]] = (config, process)
        logger.info("Gravador FFmpeg iniciado para câmera %s.", camera["id"])

    async def _stop(self, camera_id: str, process: asyncio.subprocess.Process) -> None:
        self.processes.pop(camera_id, None)
        if process.returncode is None:
            process.terminate()
            try:
                await asyncio.wait_for(process.wait(), timeout=5)
            except asyncio.TimeoutError:
                process.kill()
                await process.wait()

    def prune(self) -> None:
        cutoff = datetime.now(timezone.utc) - timedelta(days=get_settings()["retention_days"])
        if not RECORDINGS_DIR.exists():
            return
        for path in RECORDINGS_DIR.glob("*/*.mp4"):
            try:
                if datetime.fromtimestamp(path.stat().st_mtime, timezone.utc) < cutoff:
                    path.unlink()
            except FileNotFoundError:
                continue

    async def shutdown(self) -> None:
        for camera_id, (_, process) in list(self.processes.items()):
            await self._stop(camera_id, process)


recording_manager = RecordingManager()


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    RECORDINGS_DIR.mkdir(parents=True, exist_ok=True)
    await ensure_relay_streams()
    relay_task = asyncio.create_task(_relay_reconcile_loop())
    recording_task = asyncio.create_task(recording_manager.run())
    try:
        yield
    finally:
        relay_task.cancel()
        recording_task.cancel()
        with suppress(asyncio.CancelledError):
            await relay_task
        with suppress(asyncio.CancelledError):
            await recording_task
        await recording_manager.shutdown()


async def _relay_reconcile_loop() -> None:
    while True:
        await asyncio.sleep(30)
        await ensure_relay_streams()


app = FastAPI(title="Corujão NVR API", version="1.0.0", lifespan=lifespan)


@app.middleware("http")
async def apply_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; "
        "form-action 'self'; img-src 'self' data:; media-src 'self' blob:; "
        "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:"
    )
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
        response.headers["Pragma"] = "no-cache"
    return response


@app.get("/api/health")
async def health() -> dict:
    try:
        relay_response = await relay_request("GET", "/api/streams")
        relay_streams = relay_response.json()
        if not isinstance(relay_streams, dict):
            raise ValueError("Resposta de streams inválida.")
        relay_online = True
        relay_error = None
    except (httpx.HTTPError, json.JSONDecodeError, ValueError) as exc:
        relay_streams = {}
        relay_online = False
        relay_error = f"go2rtc indisponível: {exc.__class__.__name__}."

    cameras = get_camera_rows()
    checks = await asyncio.gather(*(check_camera_tcp(camera) for camera in cameras))
    camera_health = []
    for camera, check in zip(cameras, checks):
        stream_info = relay_streams.get(camera["stream_key"], {})
        producers = stream_info.get("producers", []) if isinstance(stream_info, dict) else []
        producer_statuses = [str(producer.get("status", "")).lower() for producer in producers]
        producer_online = bool(producers) and not any(status in {"offline", "error", "connecting"} for status in producer_statuses)
        camera_health.append({
            "id": camera["id"],
            "name": camera["name"],
            "online": bool(relay_online and check and producer_online),
            "tcp_rtsp": check,
            "diagnostic": (
                "Stream RTSP ativo no relay."
                if relay_online and check and producer_online
                else "go2rtc offline."
                if not relay_online
                else "Porta RTSP inacessível."
                if not check
                else "Stream ainda não foi estabelecido no go2rtc."
            ),
        })

    return {
        "api": {"online": True},
        "go2rtc": {"online": relay_online, "error": relay_error},
        "recorder": {"available": shutil.which("ffmpeg") is not None},
        "cameras": camera_health,
        "timezone": "America/Manaus",
    }


@app.get("/api/cameras")
async def list_cameras() -> list[dict]:
    return [public_camera(camera) for camera in get_camera_rows()]


@app.post("/api/cameras")
async def create_camera(payload: CameraInput) -> dict:
    camera_id = uuid4().hex
    now = datetime.now(timezone.utc).isoformat()
    camera = {
        "id": camera_id,
        "stream_key": f"cam_{camera_id}",
        **payload.model_dump(),
        "enabled": 1,
        "created_at": now,
        "updated_at": now,
    }
    with db_session() as connection:
        connection.execute(
            """INSERT INTO cameras
               (id, stream_key, name, ip, port, path, username, password, enabled, created_at, updated_at)
               VALUES (:id, :stream_key, :name, :ip, :port, :path, :username, :password, :enabled, :created_at, :updated_at)""",
            camera,
        )
    configured, error = await configure_stream(camera, create=True)
    return public_camera(camera, relay_configured=configured, relay_error=error)


@app.post("/api/cameras/test")
async def test_camera(payload: CameraTestInput) -> dict:
    data = payload.model_dump(exclude={"camera_id"})
    if payload.camera_id:
        camera = find_camera(payload.camera_id)
        if not camera:
            raise HTTPException(status_code=404, detail="Câmera não encontrada.")
        if not data["username"]:
            data["username"] = camera["username"]
        if not data["password"]:
            data["password"] = camera["password"]
    return await test_rtsp(data)


@app.put("/api/cameras/{camera_id}")
async def update_camera(camera_id: str, payload: CameraInput) -> dict:
    camera = find_camera(camera_id)
    if not camera:
        raise HTTPException(status_code=404, detail="Câmera não encontrada.")
    data = payload.model_dump()
    if not data["username"]:
        data["username"] = camera["username"]
    if not data["password"]:
        data["password"] = camera["password"]
    data["updated_at"] = datetime.now(timezone.utc).isoformat()
    with db_session() as connection:
        connection.execute(
            """UPDATE cameras SET name=:name, ip=:ip, port=:port, path=:path,
               username=:username, password=:password, updated_at=:updated_at WHERE id=:id""",
            {**data, "id": camera_id},
        )
    updated = find_camera(camera_id)
    configured, error = await configure_stream(updated)
    return public_camera(updated, relay_configured=configured, relay_error=error)


@app.delete("/api/cameras/{camera_id}")
async def delete_camera(camera_id: str) -> dict:
    camera = find_camera(camera_id)
    if not camera:
        raise HTTPException(status_code=404, detail="Câmera não encontrada.")
    with db_session() as connection:
        connection.execute("DELETE FROM events WHERE camera_id = ?", (camera_id,))
        connection.execute("DELETE FROM cameras WHERE id = ?", (camera_id,))
    try:
        await relay_request("DELETE", "/api/streams", params={"src": camera["stream_key"]})
        relay_error = None
    except httpx.HTTPError as exc:
        relay_error = f"go2rtc não removeu o stream: {exc.__class__.__name__}."
        logger.warning("%s camera=%s", relay_error, camera_id)
    return {"deleted": True, "relay_error": relay_error}


@app.get("/api/settings")
async def read_settings() -> dict:
    return get_settings()


@app.put("/api/settings")
async def update_settings(payload: SettingsInput) -> dict:
    with db_session() as connection:
        connection.execute(
            "INSERT INTO settings(key, value) VALUES('retention_days', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (str(payload.retention_days),),
        )
    recording_manager.prune()
    return get_settings()


@app.get("/api/events")
async def list_events() -> list[dict]:
    with db_session() as connection:
        rows = connection.execute(
            "SELECT id, camera_id, kind, message, created_at FROM events ORDER BY created_at DESC LIMIT 500"
        ).fetchall()
    return [dict(row) for row in rows]


@app.post("/api/events")
async def create_event(payload: EventInput) -> dict:
    if not find_camera(payload.camera_id):
        raise HTTPException(status_code=404, detail="Câmera do evento não encontrada.")
    event = {
        "id": uuid4().hex,
        "camera_id": payload.camera_id,
        "kind": payload.kind.strip(),
        "message": payload.message.strip(),
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    with db_session() as connection:
        connection.execute(
            "INSERT INTO events(id, camera_id, kind, message, created_at) VALUES(:id, :camera_id, :kind, :message, :created_at)",
            event,
        )
    return event


@app.get("/api/recordings")
async def list_recordings() -> list[dict]:
    cameras = {camera["id"]: camera for camera in get_camera_rows()}
    if not RECORDINGS_DIR.exists():
        return []
    recordings = []
    for path in RECORDINGS_DIR.glob("*/*.mp4"):
        try:
            stat = path.stat()
            created_at = datetime.fromtimestamp(stat.st_mtime, MANAUS).isoformat()
        except FileNotFoundError:
            continue
        camera_id = path.parent.name
        recordings.append({
            "id": path.name,
            "camera_id": camera_id,
            "camera_name": cameras.get(camera_id, {}).get("name", camera_id),
            "created_at": created_at,
            "size_bytes": stat.st_size,
            "url": f"/api/recordings/{urllib.parse.quote(path.name)}",
        })
    return sorted(recordings, key=lambda item: item["created_at"], reverse=True)


@app.get("/api/recordings/{recording_id}")
async def read_recording(recording_id: str):
    if not re.fullmatch(r"[A-Za-z0-9_-]+_\d{8}_\d{6}\.mp4", recording_id):
        raise HTTPException(status_code=404, detail="Gravação não encontrada.")
    matches = list(RECORDINGS_DIR.glob(f"*/{recording_id}"))
    if len(matches) != 1 or not matches[0].is_file():
        raise HTTPException(status_code=404, detail="Gravação não encontrada.")
    return FileResponse(
        matches[0],
        media_type="video/mp4",
        filename=recording_id,
        content_disposition_type="inline",
    )


@app.get("/relay/video-rtc.js")
async def relay_player_script():
    try:
        response = await relay_request("GET", "/video-rtc.js")
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=503, detail="Player go2rtc indisponível.") from exc
    return Response(response.content, media_type="text/javascript")


@app.get("/relay/api/stream.mjpeg")
async def relay_mjpeg(src: str = Query(min_length=1, max_length=64)):
    camera = next((item for item in get_camera_rows() if item["stream_key"] == src), None)
    if not camera:
        raise HTTPException(status_code=404, detail="Stream não encontrado.")

    async def stream():
        async with httpx.AsyncClient(timeout=None) as client:
            async with client.stream(
                "GET", f"{GO2RTC_API_URL}/api/stream.mjpeg", params={"src": src}
            ) as response:
                response.raise_for_status()
                async for chunk in response.aiter_bytes():
                    yield chunk

    return StreamingResponse(stream(), media_type="multipart/x-mixed-replace; boundary=frame")


@app.websocket("/relay/api/ws")
async def relay_websocket(websocket: WebSocket, src: str = Query(min_length=1, max_length=64)):
    origin = websocket.headers.get("origin")
    if origin:
        scheme = "https" if websocket.url.scheme == "wss" else "http"
        expected_origin = f"{scheme}://{websocket.headers.get('host', '')}"
        if origin != expected_origin:
            await websocket.close(code=1008, reason="Origem não permitida.")
            return
    camera = next((item for item in get_camera_rows() if item["stream_key"] == src), None)
    if not camera:
        await websocket.close(code=1008, reason="Stream não encontrado.")
        return
    await websocket.accept()
    relay_ws_url = f"{GO2RTC_API_URL.replace('http://', 'ws://').replace('https://', 'wss://')}/api/ws?src={urllib.parse.quote(src)}"
    try:
        async with websockets.connect(relay_ws_url, max_size=None, open_timeout=10, ping_interval=20) as upstream:
            async def client_to_relay():
                while True:
                    message = await websocket.receive()
                    if message["type"] == "websocket.disconnect":
                        return
                    if message.get("text") is not None:
                        await upstream.send(message["text"])
                    elif message.get("bytes") is not None:
                        await upstream.send(message["bytes"])

            async def relay_to_client():
                async for message in upstream:
                    if isinstance(message, str):
                        await websocket.send_text(message)
                    else:
                        await websocket.send_bytes(message)

            tasks = [asyncio.create_task(client_to_relay()), asyncio.create_task(relay_to_client())]
            done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in pending:
                task.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
            for task in done:
                task.result()
    except WebSocketDisconnect:
        return
    except (OSError, websockets.WebSocketException, asyncio.TimeoutError) as exc:
        logger.warning("Falha no relay WebSocket do stream %s: %s", src, exc.__class__.__name__)
        with suppress(RuntimeError):
            await websocket.close(code=1011, reason="go2rtc indisponível.")


@app.get("/", include_in_schema=False)
@app.get("/index.html", include_in_schema=False)
async def frontend_index():
    return FileResponse(ROOT / "index.html", media_type="text/html")


@app.get("/styles.css", include_in_schema=False)
async def frontend_styles():
    return FileResponse(ROOT / "styles.css", media_type="text/css")


@app.get("/app.js", include_in_schema=False)
async def frontend_script():
    return FileResponse(ROOT / "app.js", media_type="text/javascript")
