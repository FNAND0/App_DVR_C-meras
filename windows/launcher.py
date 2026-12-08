import ctypes
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from ctypes import wintypes
from pathlib import Path

import uvicorn


APP_DIR = Path(sys.executable).resolve().parent
DATA_DIR = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "CorujaoNVR" / "Data"
UI_URL = "http://127.0.0.1:8000"
MUTEX_NAME = "Local\\CorujaoNVR"
ERROR_ALREADY_EXISTS = 183


def acquire_single_instance_mutex():
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateMutexW.argtypes = (wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR)
    kernel32.CreateMutexW.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel32.CloseHandle.restype = wintypes.BOOL
    handle = kernel32.CreateMutexW(None, False, MUTEX_NAME)
    if not handle:
        error = ctypes.get_last_error()
        raise OSError(error, "Não foi possível criar o bloqueio de instância única.")
    if ctypes.get_last_error() == ERROR_ALREADY_EXISTS:
        kernel32.CloseHandle(handle)
        webbrowser.open(UI_URL)
        return None
    return handle


def close_mutex(handle) -> None:
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel32.CloseHandle.restype = wintypes.BOOL
    if not kernel32.CloseHandle(handle):
        error = ctypes.get_last_error()
        raise OSError(error, "Não foi possível liberar o bloqueio de instância única.")


def open_dashboard_when_ready():
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"{UI_URL}/api/cameras", timeout=2):
                webbrowser.open(UI_URL)
                return
        except (urllib.error.URLError, TimeoutError):
            time.sleep(0.5)
    print("O painel não iniciou a tempo. Verifique as mensagens de erro acima.")


def main() -> int:
    mutex = acquire_single_instance_mutex()
    if mutex is None:
        return 0

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    logs_dir = DATA_DIR.parent / "Logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("NVR_DATA_DIR", str(DATA_DIR))
    os.environ.setdefault("GO2RTC_API_URL", "http://127.0.0.1:1984")
    os.environ.setdefault("GO2RTC_RTSP_URL", "rtsp://127.0.0.1:8554")
    os.environ.setdefault("TZ", "America/Manaus")
    os.environ["PATH"] = f"{APP_DIR / 'bin'}{os.pathsep}{os.environ.get('PATH', '')}"
    from server.main import app

    relay_path = APP_DIR / "bin" / "go2rtc.exe"
    relay_config = APP_DIR / "go2rtc.windows.yaml"
    if not relay_path.is_file() or not relay_config.is_file():
        close_mutex(mutex)
        raise FileNotFoundError("Os arquivos do relay go2rtc não foram encontrados na instalação.")

    relay_log = open(logs_dir / "go2rtc.log", "a", encoding="utf-8")
    relay = None
    try:
        with socket.socket() as port_check:
            port_check.bind(("127.0.0.1", 8000))

        relay = subprocess.Popen(
            [str(relay_path), "-config", str(relay_config)],
            cwd=APP_DIR,
            stdin=subprocess.DEVNULL,
            stdout=relay_log,
            stderr=subprocess.STDOUT,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        time.sleep(0.5)
        if relay.poll() is not None:
            raise RuntimeError(
                f"go2rtc encerrou durante a inicialização (código {relay.returncode}). "
                f"Consulte {logs_dir / 'go2rtc.log'}."
            )

        threading.Thread(target=open_dashboard_when_ready, daemon=True).start()
        print("Corujão NVR em execução. O painel será aberto em http://127.0.0.1:8000.")
        print("Para encerrar o NVR, feche esta janela ou pressione Ctrl+C.")
        uvicorn.run(app, host="127.0.0.1", port=8000, log_level="info")
        return 0
    finally:
        if relay is not None and relay.poll() is None:
            relay.terminate()
            try:
                relay.wait(timeout=5)
            except subprocess.TimeoutExpired:
                relay.kill()
                relay.wait()
        relay_log.close()
        close_mutex(mutex)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise SystemExit(0)
    except Exception as error:
        print(f"Não foi possível iniciar o Corujão NVR: {error}")
        input("Pressione Enter para fechar.")
        raise SystemExit(1)
