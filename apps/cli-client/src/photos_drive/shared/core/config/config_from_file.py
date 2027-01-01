import configparser
from datetime import datetime, timezone
import json
import logging
import os
import re
import threading
import time
from typing import Callable, Optional
import uuid

from bson.objectid import ObjectId
from google.oauth2.credentials import Credentials
from typing_extensions import override

from photos_drive.shared.core.albums.album_id import AlbumId
from photos_drive.shared.core.config.config import (
    AddCloudinaryConfigRequest,
    AddGPhotosConfigRequest,
    AddMongoDbConfigRequest,
    AddMongoDbVectorStoreConfigRequest,
    AddVectorStoreConfigRequest,
    CloudinaryConfig,
    CommitRefreshedCredentialsRequest,
    Config,
    GPhotosAuthStatus,
    GPhotosConfig,
    MarkGPhotosReauthRequiredRequest,
    MongoDbConfig,
    MongoDbVectorStoreConfig,
    UpdateCloudinaryConfigRequest,
    UpdateGPhotosConfigRequest,
    UpdateMongoDbConfigRequest,
    UpdateMongoDbVectorStoreConfigRequest,
    UpdateVectorStoreConfigRequest,
    VectorStoreConfig,
)
from photos_drive.shared.core.locks.distributed_lock_from_file import (
    DistributedLockFromFile,
)

GPHOTOS_CONFIG_TYPE = "gphotos_config"
CLOUDINARY_CONFIG_TYPE = "cloudinary_config"
MONGODB_CONFIG_TYPE = "mongodb_config"
ROOT_ALBUM_TYPE = "root_album"

VECTOR_STORE_TYPE = 'vector_store_config'
MONGODB_VECTOR_STORE_TYPE = 'mongodb_vector_store'

INI_WRITE_LOCK_KEY = "ini_write"
INI_WRITE_LOCK_TTL_SECONDS = 15
INI_WRITE_MAX_WAIT_SECONDS = 10.0
INI_WRITE_POLL_SECONDS = 0.025

logger = logging.getLogger(__name__)

_INI_QUOTE_PATTERN = re.compile(r'[;#\r\n]|^\s|\s$|^["\']')


def _quote_ini_value(raw: str) -> str:
    if _INI_QUOTE_PATTERN.search(raw):
        return json.dumps(raw)
    return raw


def _unquote_ini_value(raw: str) -> str:
    stripped = raw.strip()
    if len(stripped) >= 2 and stripped[0] == '"' and stripped[-1] == '"':
        try:
            parsed = json.loads(stripped)
            if isinstance(parsed, str):
                return parsed
        except json.JSONDecodeError:
            return raw
    return raw


def _parse_iso_to_naive_utc(raw: Optional[str]) -> Optional[datetime]:
    if not raw:
        return None
    normalized = raw[:-1] + "+00:00" if raw.endswith("Z") else raw
    dt = datetime.fromisoformat(normalized)
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def _format_expiry_iso(dt: Optional[datetime]) -> Optional[str]:
    if dt is None:
        return None
    aware = (
        dt.replace(tzinfo=timezone.utc)
        if dt.tzinfo is None
        else dt.astimezone(timezone.utc)
    )
    return aware.isoformat().replace("+00:00", "Z")


class ConfigFromFile(Config):
    """Represents the config repository stored in a config file."""

    def __init__(self, config_file_path: str):
        """
        Constructs the ConfigFromFileRepository

        Args:
            config_file_path (str): The file path to the config file
        """
        self._config_file_path = config_file_path
        self._thread_lock = threading.RLock()
        self._write_lock_store = DistributedLockFromFile(config_file_path)
        self._config = self.__read_parser_from_disk()

    def get_config_file_path(self) -> str:
        """Returns the file path of the underlying INI config file."""
        return self._config_file_path

    def __read_parser_from_disk(self) -> configparser.ConfigParser:
        parser = configparser.ConfigParser(interpolation=None)
        parser.read(self._config_file_path)
        return parser

    def __reload_from_disk(self) -> configparser.ConfigParser:
        self._config = self.__read_parser_from_disk()
        return self._config

    def __get_option(
        self, parser: configparser.ConfigParser, section_id: str, option: str
    ) -> str:
        return _unquote_ini_value(parser.get(section_id, option))

    def __set_option(
        self,
        parser: configparser.ConfigParser,
        section_id: str,
        option: str,
        value: str,
    ) -> None:
        parser.set(section_id, option, _quote_ini_value(value))

    @override
    def get_mongodb_configs(self) -> list[MongoDbConfig]:
        with self._thread_lock:
            parser = self.__reload_from_disk()
            configs = []
            for section_id in parser.sections():
                if self.__get_option(parser, section_id, "type") != MONGODB_CONFIG_TYPE:
                    continue

                config = MongoDbConfig(
                    id=ObjectId(section_id.strip()),
                    name=self.__get_option(parser, section_id, "name"),
                    read_write_connection_string=self.__get_option(
                        parser, section_id, "read_write_connection_string"
                    ),
                    read_only_connection_string=self.__get_option(
                        parser, section_id, "read_only_connection_string"
                    ),
                )
                configs.append(config)

            return configs

    @override
    def add_mongodb_config(self, request: AddMongoDbConfigRequest) -> MongoDbConfig:
        created_id: Optional[ObjectId] = None

        def mutate(parser: configparser.ConfigParser) -> bool:
            nonlocal created_id
            created_id = self.__generate_unique_object_id(parser)
            id_str = str(created_id)
            parser.add_section(id_str)
            self.__set_option(parser, id_str, "type", MONGODB_CONFIG_TYPE)
            self.__set_option(parser, id_str, "name", request.name)
            self.__set_option(
                parser,
                id_str,
                "read_write_connection_string",
                request.read_write_connection_string,
            )
            self.__set_option(
                parser,
                id_str,
                "read_only_connection_string",
                request.read_only_connection_string,
            )
            return True

        self.__with_atomic_write(mutate)
        assert created_id is not None
        return MongoDbConfig(
            id=created_id,
            name=request.name,
            read_write_connection_string=request.read_write_connection_string,
            read_only_connection_string=request.read_only_connection_string,
        )

    @override
    def update_mongodb_config(self, request: UpdateMongoDbConfigRequest):
        def mutate(parser: configparser.ConfigParser) -> bool:
            id_str = str(request.id)
            if not parser.has_section(id_str):
                raise ValueError(f"Cannot find MongoDB config {request.id}")

            if self.__get_option(parser, id_str, "type") != MONGODB_CONFIG_TYPE:
                raise ValueError(f"ID {request.id} is not a MongoDB config")

            if request.new_name:
                self.__set_option(parser, id_str, "name", request.new_name)

            if request.new_read_write_connection_string:
                self.__set_option(
                    parser,
                    id_str,
                    "read_write_connection_string",
                    request.new_read_write_connection_string,
                )

            if request.new_read_only_connection_string:
                self.__set_option(
                    parser,
                    id_str,
                    "read_only_connection_string",
                    request.new_read_only_connection_string,
                )
            return True

        self.__with_atomic_write(mutate)

    @override
    def get_gphotos_configs(self) -> list[GPhotosConfig]:
        with self._thread_lock:
            parser = self.__reload_from_disk()
            configs = []
            for section_id in parser.sections():
                if self.__get_option(parser, section_id, "type") != GPHOTOS_CONFIG_TYPE:
                    continue
                configs.append(self.__parse_gphotos_section(parser, section_id))
            return configs

    @override
    def get_gphotos_config_by_id(self, id: ObjectId) -> GPhotosConfig:
        with self._thread_lock:
            parser = self.__reload_from_disk()
            id_str = str(id)
            self.__require_gphotos_section(parser, id_str)
            return self.__parse_gphotos_section(parser, id_str)

    @override
    def add_gphotos_config(self, request: AddGPhotosConfigRequest) -> GPhotosConfig:
        created_id: Optional[ObjectId] = None

        def mutate(parser: configparser.ConfigParser) -> bool:
            nonlocal created_id
            created_id = self.__generate_unique_object_id(parser)
            id_str = str(created_id)
            parser.add_section(id_str)
            self.__set_option(parser, id_str, "type", GPHOTOS_CONFIG_TYPE)
            self.__set_option(parser, id_str, "name", str(request.name))
            self.__set_read_write_credentials(
                parser, id_str, request.read_write_credentials
            )
            return True

        self.__with_atomic_write(mutate)
        assert created_id is not None
        return GPhotosConfig(
            id=created_id,
            name=request.name,
            read_write_credentials=request.read_write_credentials,
            token_version=0,
            last_fencing_token=0,
            auth_status="ACTIVE",
        )

    @override
    def update_gphotos_config(self, request: UpdateGPhotosConfigRequest):
        def mutate(parser: configparser.ConfigParser) -> bool:
            id_str = str(request.id)
            self.__require_gphotos_section(parser, id_str)

            if request.new_name:
                self.__set_option(parser, id_str, "name", str(request.new_name))

            if request.new_read_write_credentials:
                current_version = self.__get_int_option(parser, id_str, "token_version")
                self.__set_read_write_credentials(
                    parser, id_str, request.new_read_write_credentials
                )
                self.__set_option(
                    parser, id_str, "token_version", str(current_version + 1)
                )
                self.__set_option(parser, id_str, "auth_status", "ACTIVE")

            return True

        self.__with_atomic_write(mutate)

    @override
    def commit_refreshed_credentials(
        self, request: CommitRefreshedCredentialsRequest
    ) -> bool:
        committed = False

        def mutate(parser: configparser.ConfigParser) -> bool:
            nonlocal committed
            id_str = str(request.id)
            self.__require_gphotos_section(parser, id_str)

            current_version = self.__get_int_option(parser, id_str, "token_version")
            current_fencing = self.__get_int_option(
                parser, id_str, "last_fencing_token"
            )
            if (
                current_version != request.expected_token_version
                or current_fencing >= request.fencing_token
            ):
                return False

            self.__set_read_write_credentials(parser, id_str, request.new_credentials)
            self.__set_option(parser, id_str, "token_version", str(current_version + 1))
            self.__set_option(
                parser, id_str, "last_fencing_token", str(request.fencing_token)
            )
            self.__set_option(parser, id_str, "auth_status", "ACTIVE")
            committed = True
            return True

        self.__with_atomic_write(mutate)
        return committed

    @override
    def mark_gphotos_reauth_required(
        self, request: MarkGPhotosReauthRequiredRequest
    ) -> None:
        def mutate(parser: configparser.ConfigParser) -> bool:
            id_str = str(request.id)
            self.__require_gphotos_section(parser, id_str)
            current_version = self.__get_int_option(parser, id_str, "token_version")
            if current_version != request.expected_token_version:
                return False
            self.__set_option(parser, id_str, "auth_status", "REAUTH_REQUIRED")
            return True

        self.__with_atomic_write(mutate)

    @override
    def get_cloudinary_configs(self) -> list[CloudinaryConfig]:
        with self._thread_lock:
            parser = self.__reload_from_disk()
            configs: list[CloudinaryConfig] = []
            for section_id in parser.sections():
                if (
                    self.__get_option(parser, section_id, "type")
                    != CLOUDINARY_CONFIG_TYPE
                ):
                    continue
                configs.append(self.__parse_cloudinary_section(parser, section_id))
            return configs

    @override
    def get_cloudinary_config_by_id(self, id: ObjectId) -> CloudinaryConfig:
        with self._thread_lock:
            parser = self.__reload_from_disk()
            id_str = str(id)
            self.__require_cloudinary_section(parser, id_str)
            return self.__parse_cloudinary_section(parser, id_str)

    @override
    def add_cloudinary_config(
        self, request: AddCloudinaryConfigRequest
    ) -> CloudinaryConfig:
        created_id: Optional[ObjectId] = None

        def mutate(parser: configparser.ConfigParser) -> bool:
            nonlocal created_id
            created_id = self.__generate_unique_object_id(parser)
            id_str = str(created_id)
            parser.add_section(id_str)
            self.__set_option(parser, id_str, "type", CLOUDINARY_CONFIG_TYPE)
            self.__set_option(parser, id_str, "name", str(request.name))
            self.__set_option(parser, id_str, "cloud_name", str(request.cloud_name))
            self.__set_option(parser, id_str, "api_key", str(request.api_key))
            self.__set_option(parser, id_str, "api_secret", str(request.api_secret))
            self.__set_option(
                parser, id_str, "reserved_credits", str(float(request.reserved_credits))
            )
            return True

        self.__with_atomic_write(mutate)
        assert created_id is not None
        return CloudinaryConfig(
            id=created_id,
            name=request.name,
            cloud_name=request.cloud_name,
            api_key=request.api_key,
            api_secret=request.api_secret,
            reserved_credits=float(request.reserved_credits),
        )

    @override
    def update_cloudinary_config(self, request: UpdateCloudinaryConfigRequest):
        def mutate(parser: configparser.ConfigParser) -> bool:
            id_str = str(request.id)
            self.__require_cloudinary_section(parser, id_str)

            if request.new_name is not None:
                self.__set_option(parser, id_str, "name", str(request.new_name))
            if request.new_cloud_name is not None:
                self.__set_option(
                    parser, id_str, "cloud_name", str(request.new_cloud_name)
                )
            if request.new_api_key is not None:
                self.__set_option(parser, id_str, "api_key", str(request.new_api_key))
            if request.new_api_secret is not None:
                self.__set_option(
                    parser, id_str, "api_secret", str(request.new_api_secret)
                )
            if request.new_reserved_credits is not None:
                self.__set_option(
                    parser,
                    id_str,
                    "reserved_credits",
                    str(float(request.new_reserved_credits)),
                )
            return True

        self.__with_atomic_write(mutate)

    def __require_cloudinary_section(
        self, parser: configparser.ConfigParser, id_str: str
    ) -> None:
        if not parser.has_section(id_str):
            raise ValueError(f"Cannot find Cloudinary config {id_str}")
        if self.__get_option(parser, id_str, "type") != CLOUDINARY_CONFIG_TYPE:
            raise ValueError(f"ID {id_str} is not a Cloudinary config")

    def __parse_cloudinary_section(
        self, parser: configparser.ConfigParser, section_id: str
    ) -> CloudinaryConfig:
        reserved_credits = 5.0
        if parser.has_option(section_id, "reserved_credits"):
            try:
                reserved_credits = float(
                    self.__get_option(parser, section_id, "reserved_credits").strip()
                )
            except ValueError:
                reserved_credits = 5.0

        return CloudinaryConfig(
            id=ObjectId(section_id.strip()),
            name=self.__get_option(parser, section_id, "name"),
            cloud_name=self.__get_option(parser, section_id, "cloud_name"),
            api_key=self.__get_option(parser, section_id, "api_key"),
            api_secret=self.__get_option(parser, section_id, "api_secret"),
            reserved_credits=reserved_credits,
        )

    def __require_gphotos_section(
        self, parser: configparser.ConfigParser, id_str: str
    ) -> None:
        if not parser.has_section(id_str):
            raise ValueError(f"Cannot find GPhotos config {id_str}")
        if self.__get_option(parser, id_str, "type") != GPHOTOS_CONFIG_TYPE:
            raise ValueError(f"ID {id_str} is not a GPhotos config")

    def __get_with_fallback(
        self,
        parser: configparser.ConfigParser,
        section_id: str,
        primary_key: str,
        legacy_key: str,
    ) -> str:
        if parser.has_option(section_id, primary_key):
            return self.__get_option(parser, section_id, primary_key)
        return self.__get_option(parser, section_id, legacy_key)

    def __get_int_option(
        self,
        parser: configparser.ConfigParser,
        section_id: str,
        option: str,
        default: int = 0,
    ) -> int:
        if not parser.has_option(section_id, option):
            return default
        try:
            return int(self.__get_option(parser, section_id, option).strip())
        except ValueError:
            return default

    def __parse_gphotos_section(
        self, parser: configparser.ConfigParser, section_id: str
    ) -> GPhotosConfig:
        raw_expiry = (
            self.__get_option(parser, section_id, "read_write_expires_at")
            if parser.has_option(section_id, "read_write_expires_at")
            else None
        )
        raw_status = (
            self.__get_option(parser, section_id, "auth_status").strip()
            if parser.has_option(section_id, "auth_status")
            else "ACTIVE"
        )
        auth_status: GPhotosAuthStatus = (
            "REAUTH_REQUIRED" if raw_status == "REAUTH_REQUIRED" else "ACTIVE"
        )

        return GPhotosConfig(
            id=ObjectId(section_id.strip()),
            name=self.__get_option(parser, section_id, "name"),
            read_write_credentials=Credentials(
                token=self.__get_with_fallback(
                    parser,
                    section_id,
                    "read_write_token",
                    "read_write_credentials_token",
                ),
                refresh_token=self.__get_with_fallback(
                    parser,
                    section_id,
                    "read_write_refresh_token",
                    "read_write_credentials_refresh_token",
                ),
                client_id=self.__get_with_fallback(
                    parser,
                    section_id,
                    "read_write_client_id",
                    "read_write_credentials_client_id",
                ),
                client_secret=self.__get_with_fallback(
                    parser,
                    section_id,
                    "read_write_client_secret",
                    "read_write_credentials_client_secret",
                ),
                token_uri=self.__get_with_fallback(
                    parser,
                    section_id,
                    "read_write_token_uri",
                    "read_write_credentials_token_uri",
                ),
                expiry=_parse_iso_to_naive_utc(raw_expiry),
            ),
            token_version=self.__get_int_option(parser, section_id, "token_version"),
            last_fencing_token=self.__get_int_option(
                parser, section_id, "last_fencing_token"
            ),
            auth_status=auth_status,
        )

    def __set_read_write_credentials(
        self,
        parser: configparser.ConfigParser,
        id_str: str,
        creds: Credentials,
    ):
        for legacy_key in (
            "read_write_credentials_token",
            "read_write_credentials_refresh_token",
            "read_write_credentials_client_id",
            "read_write_credentials_client_secret",
            "read_write_credentials_token_uri",
        ):
            parser.remove_option(id_str, legacy_key)

        self.__set_option(parser, id_str, "read_write_token", str(creds.token))
        self.__set_option(
            parser, id_str, "read_write_refresh_token", str(creds.refresh_token)
        )
        self.__set_option(parser, id_str, "read_write_client_id", str(creds.client_id))
        self.__set_option(
            parser, id_str, "read_write_client_secret", str(creds.client_secret)
        )
        self.__set_option(parser, id_str, "read_write_token_uri", str(creds.token_uri))

        iso_expiry = _format_expiry_iso(creds.expiry)
        if iso_expiry is not None:
            self.__set_option(parser, id_str, "read_write_expires_at", iso_expiry)
        else:
            parser.remove_option(id_str, "read_write_expires_at")

    @override
    def get_root_album_id(self) -> AlbumId:
        with self._thread_lock:
            parser = self.__reload_from_disk()
            for section_id in parser.sections():
                if self.__get_option(parser, section_id, "type") != ROOT_ALBUM_TYPE:
                    continue

                return AlbumId(
                    client_id=ObjectId(
                        self.__get_option(parser, section_id, "client_id").strip()
                    ),
                    object_id=ObjectId(
                        self.__get_option(parser, section_id, "object_id").strip()
                    ),
                )

            raise ValueError("Cannot find root album")

    @override
    def set_root_album_id(self, album_id: AlbumId):
        def mutate(parser: configparser.ConfigParser) -> bool:
            client_id = self.__generate_unique_object_id(parser)
            client_id_str = str(client_id)
            parser.add_section(client_id_str)
            self.__set_option(parser, client_id_str, "type", ROOT_ALBUM_TYPE)
            self.__set_option(
                parser, client_id_str, "client_id", str(album_id.client_id)
            )
            self.__set_option(
                parser, client_id_str, "object_id", str(album_id.object_id)
            )
            return True

        self.__with_atomic_write(mutate)

    @override
    def get_vector_store_configs(self) -> list[VectorStoreConfig]:
        with self._thread_lock:
            parser = self.__reload_from_disk()
            configs: list[VectorStoreConfig] = []
            for section_id in parser.sections():
                if (
                    self.__get_option(parser, section_id, "type")
                    == MONGODB_VECTOR_STORE_TYPE
                ):
                    configs.append(
                        self.__parse_mongodb_vector_store_config(parser, section_id)
                    )
            return configs

    def __parse_mongodb_vector_store_config(
        self, parser: configparser.ConfigParser, section_id: str
    ) -> MongoDbVectorStoreConfig:
        return MongoDbVectorStoreConfig(
            id=ObjectId(section_id.strip()),
            name=self.__get_option(parser, section_id, "name"),
            read_write_connection_string=self.__get_option(
                parser, section_id, 'read_write_connection_string'
            ),
            read_only_connection_string=self.__get_option(
                parser, section_id, 'read_only_connection_string'
            ),
        )

    @override
    def add_vector_store_config(
        self, request: AddVectorStoreConfigRequest
    ) -> VectorStoreConfig:
        if isinstance(request, AddMongoDbVectorStoreConfigRequest):
            return self.__add_mongodb_vector_store_config(request)
        else:
            raise NotImplementedError(
                f'Adding vector store {type(request)} not supported'
            )

    def __add_mongodb_vector_store_config(
        self, request: AddMongoDbVectorStoreConfigRequest
    ) -> MongoDbVectorStoreConfig:
        created_id: Optional[ObjectId] = None

        def mutate(parser: configparser.ConfigParser) -> bool:
            nonlocal created_id
            created_id = self.__generate_unique_object_id(parser)
            client_id_str = str(created_id)
            parser.add_section(client_id_str)
            self.__set_option(parser, client_id_str, "type", MONGODB_VECTOR_STORE_TYPE)
            self.__set_option(parser, client_id_str, 'name', request.name)
            self.__set_option(
                parser,
                client_id_str,
                'read_write_connection_string',
                request.read_write_connection_string,
            )
            self.__set_option(
                parser,
                client_id_str,
                'read_only_connection_string',
                request.read_only_connection_string,
            )
            return True

        self.__with_atomic_write(mutate)
        assert created_id is not None
        return MongoDbVectorStoreConfig(
            id=created_id,
            name=request.name,
            read_write_connection_string=request.read_write_connection_string,
            read_only_connection_string=request.read_only_connection_string,
        )

    @override
    def update_vector_store_config(self, request: UpdateVectorStoreConfigRequest):
        if isinstance(request, UpdateMongoDbVectorStoreConfigRequest):
            self.__update_mongodb_vector_store_config(request)
        else:
            raise NotImplementedError(
                f'Updating vector store {type(request)} not supported'
            )

    def __update_mongodb_vector_store_config(
        self, request: UpdateMongoDbVectorStoreConfigRequest
    ):
        def mutate(parser: configparser.ConfigParser) -> bool:
            id_str = str(request.id)
            if not parser.has_section(id_str):
                raise ValueError(f"Cannot find vector store config {request.id}")

            if (
                self.__get_option(parser, id_str, "vector_store_type")
                != MONGODB_VECTOR_STORE_TYPE
            ):
                raise ValueError(f"ID {id_str} is not a MongoDB vector store config")

            if request.new_read_write_connection_string:
                self.__set_option(
                    parser,
                    id_str,
                    "read_write_connection_string",
                    request.new_read_write_connection_string,
                )

            if request.new_read_only_connection_string:
                self.__set_option(
                    parser,
                    id_str,
                    "read_only_connection_string",
                    request.new_read_only_connection_string,
                )
            return True

        self.__with_atomic_write(mutate)

    def __with_atomic_write(
        self, mutate: Callable[[configparser.ConfigParser], bool]
    ) -> None:
        with self._thread_lock:
            owner = str(uuid.uuid4())
            deadline = time.monotonic() + INI_WRITE_MAX_WAIT_SECONDS
            lease = self._write_lock_store.try_acquire(
                INI_WRITE_LOCK_KEY, owner, INI_WRITE_LOCK_TTL_SECONDS
            )
            while lease is None and time.monotonic() < deadline:
                time.sleep(INI_WRITE_POLL_SECONDS)
                lease = self._write_lock_store.try_acquire(
                    INI_WRITE_LOCK_KEY, owner, INI_WRITE_LOCK_TTL_SECONDS
                )

            if lease is None:
                raise TimeoutError(
                    f"Timed out waiting for INI write lock on {self._config_file_path}"
                )

            try:
                parser = self.__read_parser_from_disk()
                should_flush = mutate(parser)
                self._config = parser
                if should_flush:
                    self.__atomic_write_parser(parser)
            finally:
                try:
                    self._write_lock_store.release(
                        INI_WRITE_LOCK_KEY, owner, lease.fencing_token
                    )
                except Exception as exc:
                    logger.warning(
                        "Failed to release INI write lock on %s: %s",
                        self._config_file_path,
                        exc,
                    )

    def __atomic_write_parser(self, parser: configparser.ConfigParser) -> None:
        tmp_path = f"{self._config_file_path}.tmp.{os.getpid()}.{uuid.uuid4()}"
        with open(tmp_path, "w", encoding="utf-8") as tmp_file:
            parser.write(tmp_file)
            tmp_file.flush()
            os.fsync(tmp_file.fileno())
        os.replace(tmp_path, self._config_file_path)

    def flush(self):
        """
        Writes the current in-memory config back to the file atomically.
        """
        with self._thread_lock:
            self.__atomic_write_parser(self._config)

    def __generate_unique_object_id(
        self, parser: configparser.ConfigParser
    ) -> ObjectId:
        id = ObjectId()
        while parser.has_section(str(id)):
            id = ObjectId()

        return id
