import atexit
import logging
import os
from pathlib import Path
import platform
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import urllib.request
import uuid
import zipfile

from pymongo import MongoClient
from pymongo.errors import PyMongoError

logger = logging.getLogger(__name__)

# Latest MongoDB 8.0 patch release — matches MongoDB Atlas M0 Free Tier (8.0).
DEFAULT_MONGODB_VERSION = '8.0.40'

_STARTUP_TIMEOUT_SECONDS = 30.0
_SHUTDOWN_TIMEOUT_SECONDS = 10.0

_server_lock = threading.Lock()
_download_lock = threading.Lock()
_singleton_server: 'EmbeddedMongoServer | None' = None


def get_mongodb_version() -> str:
    return (
        os.environ.get('PHOTOS_DRIVE_MONGODB_VERSION')
        or os.environ.get('MONGOMS_VERSION')
        or DEFAULT_MONGODB_VERSION
    )


def _get_cache_dir() -> Path:
    env_dir = os.environ.get('PHOTOS_DRIVE_MONGODB_CACHE_DIR')
    if env_dir:
        return Path(env_dir).expanduser()
    return Path.home() / '.cache' / 'mongodb-binaries'


def _read_linux_os_release() -> dict[str, str]:
    info: dict[str, str] = {}
    os_release_path = Path('/etc/os-release')
    if not os_release_path.exists():
        return info
    for raw_line in os_release_path.read_text(encoding='utf-8').splitlines():
        line = raw_line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = line.split('=', 1)
        info[key.strip()] = value.strip().strip('"').strip("'")
    return info


def _resolve_linux_distro_target() -> str:
    os_release = _read_linux_os_release()
    distro_id = os_release.get('ID', '').lower()
    version_id = os_release.get('VERSION_ID', '')
    major = version_id.split('.', 1)[0]

    if distro_id == 'ubuntu':
        compact = version_id.replace('.', '')
        if compact in ('2404', '2204', '2004'):
            return f'ubuntu{compact}'
        return 'ubuntu2404'
    if distro_id == 'debian':
        if major in ('12', '11'):
            return f'debian{major}'
        return 'debian12'
    if distro_id in ('rhel', 'centos', 'rocky', 'almalinux', 'ol'):
        if major == '9':
            return 'rhel90'
        if major == '8':
            return 'rhel80'
        return 'rhel90'
    if distro_id == 'amzn':
        return 'amazon2023' if major == '2023' else 'amazon2'

    return 'ubuntu2404'


def _resolve_download_spec(version: str) -> tuple[str, str, str]:
    """
    Returns (download_url, cache_binary_filename, archive_kind) for the current host.
    """
    machine = platform.machine().lower()
    is_arm64 = machine in ('arm64', 'aarch64')

    if sys.platform == 'darwin':
        if is_arm64:
            return (
                f'https://fastdl.mongodb.org/osx/mongodb-macos-arm64-{version}.tgz',
                f'mongod-arm64-darwin-{version}',
                'tgz',
            )
        return (
            f'https://fastdl.mongodb.org/osx/mongodb-macos-x86_64-{version}.tgz',
            f'mongod-x64-darwin-{version}',
            'tgz',
        )

    if sys.platform.startswith('linux'):
        arch = 'aarch64' if is_arm64 else 'x86_64'
        cache_arch = 'arm64' if is_arm64 else 'x64'
        target = _resolve_linux_distro_target()
        return (
            f'https://fastdl.mongodb.org/linux/'
            f'mongodb-linux-{arch}-{target}-{version}.tgz',
            f'mongod-{cache_arch}-{target}-{version}',
            'tgz',
        )

    if sys.platform == 'win32':
        return (
            f'https://fastdl.mongodb.org/windows/'
            f'mongodb-windows-x86_64-{version}.zip',
            f'mongod-x64-win32-{version}.exe',
            'zip',
        )

    raise RuntimeError(
        f'Unsupported platform for embedded mongod: {sys.platform} ({machine})'
    )


def _extract_mongod_from_tgz(archive_path: Path, dest_path: Path) -> None:
    with tarfile.open(archive_path, 'r:gz') as tar:
        member = next(
            (
                m
                for m in tar.getmembers()
                if m.isfile() and m.name.endswith('/bin/mongod')
            ),
            None,
        )
        if member is None:
            raise RuntimeError(f'Could not find bin/mongod in {archive_path}')
        extracted = tar.extractfile(member)
        if extracted is None:
            raise RuntimeError(f'Failed to extract {member.name} from {archive_path}')
        with extracted, open(dest_path, 'wb') as out_file:
            shutil.copyfileobj(extracted, out_file)


def _extract_mongod_from_zip(archive_path: Path, dest_path: Path) -> None:
    with zipfile.ZipFile(archive_path, 'r') as zf:
        member = next(
            (name for name in zf.namelist() if name.endswith('/bin/mongod.exe')),
            None,
        )
        if member is None:
            raise RuntimeError(f'Could not find bin/mongod.exe in {archive_path}')
        with zf.open(member) as src, open(dest_path, 'wb') as out_file:
            shutil.copyfileobj(src, out_file)


def ensure_mongod_binary(version: str | None = None) -> Path:
    """
    Ensures the MongoDB `mongod` binary is available locally, downloading and
    caching it from fastdl.mongodb.org if needed.
    """
    explicit_bin = os.environ.get('PHOTOS_DRIVE_MONGOD_BIN')
    if explicit_bin:
        bin_path = Path(explicit_bin).expanduser()
        if not bin_path.exists():
            raise FileNotFoundError(
                f'PHOTOS_DRIVE_MONGOD_BIN does not exist: {bin_path}'
            )
        return bin_path

    resolved_version = version or get_mongodb_version()
    download_url, cache_filename, archive_kind = _resolve_download_spec(
        resolved_version
    )
    cache_dir = _get_cache_dir()
    cached_binary = cache_dir / cache_filename

    if cached_binary.exists():
        return cached_binary

    with _download_lock:
        if cached_binary.exists():
            return cached_binary

        cache_dir.mkdir(parents=True, exist_ok=True)
        unique_suffix = uuid.uuid4().hex
        tmp_archive = cache_dir / f'.{cache_filename}.{unique_suffix}.{archive_kind}'
        tmp_binary = cache_dir / f'.{cache_filename}.{unique_suffix}.tmp'

        try:
            logger.info(
                'Downloading MongoDB %s from %s', resolved_version, download_url
            )
            urllib.request.urlretrieve(download_url, tmp_archive)

            if archive_kind == 'tgz':
                _extract_mongod_from_tgz(tmp_archive, tmp_binary)
            else:
                _extract_mongod_from_zip(tmp_archive, tmp_binary)

            if sys.platform != 'win32':
                os.chmod(tmp_binary, 0o755)

            os.replace(tmp_binary, cached_binary)
            return cached_binary
        finally:
            for path in (tmp_archive, tmp_binary):
                try:
                    if path.exists():
                        path.unlink()
                except OSError:
                    pass


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(('127.0.0.1', 0))
        return int(sock.getsockname()[1])


class EmbeddedMongoServer:
    """
    Manages a single ephemeral local `mongod` process shared across tests,
    allowing each test client to use an isolated database on a real MongoDB
    engine without Docker or mongomock.
    """

    def __init__(self, version: str | None = None) -> None:
        self._version = version or get_mongodb_version()
        self._process: subprocess.Popen[bytes] | None = None
        self._temp_dir: tempfile.TemporaryDirectory[str] | None = None
        self._port: int | None = None
        self._client: MongoClient | None = None
        self._lock = threading.Lock()
        self._atexit_registered = False

    @property
    def uri(self) -> str:
        if self._port is None:
            raise RuntimeError('EmbeddedMongoServer has not been started')
        return f'mongodb://127.0.0.1:{self._port}'

    def start(self) -> None:
        with self._lock:
            if self._process is not None and self._process.poll() is None:
                return

            mongod_bin = ensure_mongod_binary(self._version)
            self._temp_dir = tempfile.TemporaryDirectory(prefix='photos_drive_mongod_')
            dbpath = self._temp_dir.name
            log_path = os.path.join(dbpath, 'mongod.log')
            self._port = _find_free_port()

            cmd = [
                str(mongod_bin),
                '--dbpath',
                dbpath,
                '--port',
                str(self._port),
                '--bind_ip',
                '127.0.0.1',
                '--logpath',
                log_path,
                '--noauth',
            ]
            if sys.platform != 'win32':
                cmd.append('--nounixsocket')

            self._process = subprocess.Popen(
                cmd,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )

            if not self._atexit_registered:
                atexit.register(self.stop)
                self._atexit_registered = True

            self._client = MongoClient(
                self.uri,
                directConnection=True,
                serverSelectionTimeoutMS=2000,
                connectTimeoutMS=2000,
            )

            deadline = time.monotonic() + _STARTUP_TIMEOUT_SECONDS
            last_error: Exception | None = None
            while time.monotonic() < deadline:
                if self._process.poll() is not None:
                    log_tail = self._read_log_tail(log_path)
                    self._cleanup_unlocked()
                    raise RuntimeError(
                        f'Embedded mongod exited unexpectedly:\n{log_tail}'
                    )
                try:
                    self._client.admin.command('ping')
                    return
                except PyMongoError as exc:
                    last_error = exc
                    time.sleep(0.1)

            log_tail = self._read_log_tail(log_path)
            self._cleanup_unlocked()
            raise RuntimeError(
                f'Timed out waiting for embedded mongod on port {self._port}: '
                f'{last_error}\n{log_tail}'
            )

    def get_client(self) -> MongoClient:
        if (
            self._client is None
            or self._process is None
            or self._process.poll() is not None
        ):
            self.start()
        assert self._client is not None
        return self._client

    def create_isolated_database_prefix(self) -> str:
        return f'pd_{uuid.uuid4().hex[:16]}'

    def stop(self) -> None:
        with self._lock:
            self._cleanup_unlocked()

    def _cleanup_unlocked(self) -> None:
        if self._client is not None:
            try:
                self._client.close()
            except Exception:
                pass
            self._client = None

        if self._process is not None:
            if self._process.poll() is None:
                self._process.terminate()
                try:
                    self._process.wait(timeout=_SHUTDOWN_TIMEOUT_SECONDS)
                except subprocess.TimeoutExpired:
                    self._process.kill()
                    self._process.wait(timeout=5)
            self._process = None

        if self._temp_dir is not None:
            try:
                self._temp_dir.cleanup()
            except Exception:
                pass
            self._temp_dir = None

        self._port = None

    @staticmethod
    def _read_log_tail(log_path: str, max_chars: int = 2000) -> str:
        try:
            content = Path(log_path).read_text(encoding='utf-8', errors='replace')
            return content[-max_chars:]
        except OSError:
            return '<mongod log unavailable>'


def get_embedded_mongo_server() -> EmbeddedMongoServer:
    global _singleton_server
    with _server_lock:
        if _singleton_server is None:
            _singleton_server = EmbeddedMongoServer()
            _singleton_server.start()
        return _singleton_server


def stop_embedded_mongo_server() -> None:
    global _singleton_server
    with _server_lock:
        if _singleton_server is not None:
            _singleton_server.stop()
            _singleton_server = None
