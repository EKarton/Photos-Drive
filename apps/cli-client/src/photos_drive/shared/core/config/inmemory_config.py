import threading
from typing import Dict

from bson.objectid import ObjectId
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
    GPhotosConfig,
    MarkGPhotosReauthRequiredRequest,
    MongoDbConfig,
    MongoDbVectorStoreConfig,
    UpdateCloudinaryConfigRequest,
    UpdateGPhotosConfigRequest,
    UpdateMongoDbConfigRequest,
    VectorStoreConfig,
)


class InMemoryConfig(Config):
    """Represents the config repository stored in memory."""

    def __init__(self) -> None:
        self.__lock = threading.RLock()
        self.__id_to_mongodb_config: Dict[ObjectId, MongoDbConfig] = {}
        self.__id_to_gphotos_config: Dict[ObjectId, GPhotosConfig] = {}
        self.__id_to_cloudinary_config: Dict[ObjectId, CloudinaryConfig] = {}
        self.__id_to_vector_store_config: Dict[ObjectId, VectorStoreConfig] = {}
        self.__root_album_id: AlbumId | None = None

    @override
    def get_mongodb_configs(self) -> list[MongoDbConfig]:
        with self.__lock:
            return [item for (_, item) in self.__id_to_mongodb_config.items()]

    @override
    def add_mongodb_config(self, request: AddMongoDbConfigRequest) -> MongoDbConfig:
        with self.__lock:
            new_id = self.__generate_unique_object_id()
            config = MongoDbConfig(
                id=new_id,
                name=request.name,
                read_write_connection_string=request.read_write_connection_string,
                read_only_connection_string=request.read_only_connection_string,
            )
            self.__id_to_mongodb_config[new_id] = config
            return config

    @override
    def update_mongodb_config(self, request: UpdateMongoDbConfigRequest):
        with self.__lock:
            if request.id not in self.__id_to_mongodb_config:
                raise ValueError(f"Mongo Config ID {request.id} does not exist")

            old_config = self.__id_to_mongodb_config[request.id]
            new_config = MongoDbConfig(
                id=old_config.id,
                name=request.new_name if request.new_name else old_config.name,
                read_write_connection_string=(
                    request.new_read_write_connection_string
                    if request.new_read_write_connection_string
                    else old_config.read_write_connection_string
                ),
                read_only_connection_string=(
                    request.new_read_only_connection_string
                    if request.new_read_only_connection_string
                    else old_config.read_only_connection_string
                ),
            )

            self.__id_to_mongodb_config[request.id] = new_config

    @override
    def get_gphotos_configs(self) -> list[GPhotosConfig]:
        with self.__lock:
            return [item for _, item in self.__id_to_gphotos_config.items()]

    @override
    def get_gphotos_config_by_id(self, id: ObjectId) -> GPhotosConfig:
        with self.__lock:
            if id not in self.__id_to_gphotos_config:
                raise ValueError(f"GPhotos Config ID {id} does not exist")
            return self.__id_to_gphotos_config[id]

    @override
    def add_gphotos_config(self, request: AddGPhotosConfigRequest) -> GPhotosConfig:
        with self.__lock:
            new_id = self.__generate_unique_object_id()
            config = GPhotosConfig(
                id=new_id,
                name=request.name,
                read_write_credentials=request.read_write_credentials,
                token_version=0,
                last_fencing_token=0,
                auth_status="ACTIVE",
            )
            self.__id_to_gphotos_config[new_id] = config
            return config

    @override
    def update_gphotos_config(self, request: UpdateGPhotosConfigRequest):
        with self.__lock:
            if request.id not in self.__id_to_gphotos_config:
                raise ValueError(f"GPhotos Config ID {request.id} does not exist")

            old_config = self.__id_to_gphotos_config[request.id]
            has_new_creds = request.new_read_write_credentials is not None
            new_config = GPhotosConfig(
                id=old_config.id,
                name=request.new_name if request.new_name else old_config.name,
                read_write_credentials=(
                    request.new_read_write_credentials
                    if request.new_read_write_credentials
                    else old_config.read_write_credentials
                ),
                token_version=(
                    old_config.token_version + 1
                    if has_new_creds
                    else old_config.token_version
                ),
                last_fencing_token=old_config.last_fencing_token,
                auth_status="ACTIVE" if has_new_creds else old_config.auth_status,
            )

            self.__id_to_gphotos_config[request.id] = new_config

    @override
    def commit_refreshed_credentials(
        self, request: CommitRefreshedCredentialsRequest
    ) -> bool:
        with self.__lock:
            if request.id not in self.__id_to_gphotos_config:
                return False

            old_config = self.__id_to_gphotos_config[request.id]
            if (
                old_config.token_version != request.expected_token_version
                or old_config.last_fencing_token >= request.fencing_token
            ):
                return False

            self.__id_to_gphotos_config[request.id] = GPhotosConfig(
                id=old_config.id,
                name=old_config.name,
                read_write_credentials=request.new_credentials,
                token_version=old_config.token_version + 1,
                last_fencing_token=request.fencing_token,
                auth_status="ACTIVE",
            )
            return True

    @override
    def mark_gphotos_reauth_required(
        self, request: MarkGPhotosReauthRequiredRequest
    ) -> None:
        with self.__lock:
            if request.id not in self.__id_to_gphotos_config:
                return

            old_config = self.__id_to_gphotos_config[request.id]
            if old_config.token_version != request.expected_token_version:
                return

            self.__id_to_gphotos_config[request.id] = GPhotosConfig(
                id=old_config.id,
                name=old_config.name,
                read_write_credentials=old_config.read_write_credentials,
                token_version=old_config.token_version,
                last_fencing_token=old_config.last_fencing_token,
                auth_status="REAUTH_REQUIRED",
            )

    @override
    def get_cloudinary_configs(self) -> list[CloudinaryConfig]:
        with self.__lock:
            return [item for _, item in self.__id_to_cloudinary_config.items()]

    @override
    def get_cloudinary_config_by_id(self, id: ObjectId) -> CloudinaryConfig:
        with self.__lock:
            if id not in self.__id_to_cloudinary_config:
                raise ValueError(f"Cloudinary Config ID {id} does not exist")
            return self.__id_to_cloudinary_config[id]

    @override
    def add_cloudinary_config(
        self, request: AddCloudinaryConfigRequest
    ) -> CloudinaryConfig:
        with self.__lock:
            new_id = self.__generate_unique_object_id()
            config = CloudinaryConfig(
                id=new_id,
                name=request.name,
                cloud_name=request.cloud_name,
                api_key=request.api_key,
                api_secret=request.api_secret,
                reserved_credits=float(request.reserved_credits),
            )
            self.__id_to_cloudinary_config[new_id] = config
            return config

    @override
    def update_cloudinary_config(self, request: UpdateCloudinaryConfigRequest):
        with self.__lock:
            if request.id not in self.__id_to_cloudinary_config:
                raise ValueError(f"Cloudinary Config ID {request.id} does not exist")

            old = self.__id_to_cloudinary_config[request.id]
            self.__id_to_cloudinary_config[request.id] = CloudinaryConfig(
                id=old.id,
                name=request.new_name if request.new_name is not None else old.name,
                cloud_name=(
                    request.new_cloud_name
                    if request.new_cloud_name is not None
                    else old.cloud_name
                ),
                api_key=(
                    request.new_api_key
                    if request.new_api_key is not None
                    else old.api_key
                ),
                api_secret=(
                    request.new_api_secret
                    if request.new_api_secret is not None
                    else old.api_secret
                ),
                reserved_credits=(
                    float(request.new_reserved_credits)
                    if request.new_reserved_credits is not None
                    else old.reserved_credits
                ),
            )

    @override
    def get_root_album_id(self) -> AlbumId:
        with self.__lock:
            if self.__root_album_id:
                return self.__root_album_id

            raise ValueError("Cannot find root album")

    @override
    def set_root_album_id(self, album_id: AlbumId):
        with self.__lock:
            self.__root_album_id = album_id

    @override
    def get_vector_store_configs(self) -> list[VectorStoreConfig]:
        with self.__lock:
            return [item for _, item in self.__id_to_vector_store_config.items()]

    @override
    def add_vector_store_config(
        self, request: AddVectorStoreConfigRequest
    ) -> VectorStoreConfig:
        with self.__lock:
            if isinstance(request, AddMongoDbVectorStoreConfigRequest):
                return self._add_mongodb_vector_store_config(request)
            else:
                raise NotImplementedError(
                    f'Adding {request} vector store not supported!'
                )

    def _add_mongodb_vector_store_config(
        self, request: AddMongoDbVectorStoreConfigRequest
    ) -> MongoDbVectorStoreConfig:
        new_id = self.__generate_unique_object_id()
        config = MongoDbVectorStoreConfig(
            id=new_id,
            name=request.name,
            read_write_connection_string=request.read_write_connection_string,
            read_only_connection_string=request.read_only_connection_string,
        )
        self.__id_to_vector_store_config[new_id] = config
        return config

    @override
    def update_vector_store_config(self, request):
        with self.__lock:
            if isinstance(request, UpdateMongoDbConfigRequest):
                self._update_mongodb_vector_store_config(request)
            else:
                raise NotImplementedError(
                    f'Adding {request} vector store not supported!'
                )

    def _update_mongodb_vector_store_config(self, request: UpdateMongoDbConfigRequest):
        if request.id not in self.__id_to_vector_store_config:
            raise ValueError(f"Vector config {request.id} does not exist")

        old_config = self.__id_to_vector_store_config[request.id]
        if not isinstance(old_config, MongoDbVectorStoreConfig):
            raise ValueError(
                f'Vector config {request.id} is not a MongoDB Vector Store config'
            )

        new_config = MongoDbVectorStoreConfig(
            id=old_config.id,
            name=request.new_name if request.new_name else old_config.name,
            read_write_connection_string=(
                request.new_read_write_connection_string
                if request.new_read_write_connection_string
                else old_config.read_write_connection_string
            ),
            read_only_connection_string=(
                request.new_read_only_connection_string
                if request.new_read_only_connection_string
                else old_config.read_only_connection_string
            ),
        )

        self.__id_to_vector_store_config[request.id] = new_config

    def __generate_unique_object_id(self) -> ObjectId:
        id = ObjectId()
        while (
            id in self.__id_to_gphotos_config
            or id in self.__id_to_cloudinary_config
            or id in self.__id_to_mongodb_config
        ):
            id = ObjectId()

        return id
