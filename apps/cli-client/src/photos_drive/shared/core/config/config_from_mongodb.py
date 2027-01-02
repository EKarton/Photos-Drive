from datetime import datetime, timezone
import logging
from typing import Any, Dict, Mapping, Optional, cast

from bson.objectid import ObjectId
from google.oauth2.credentials import Credentials
from pymongo.mongo_client import MongoClient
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

logger = logging.getLogger(__name__)

MONGODB_VECTOR_STORE_TYPE = 'mongodb-vector-store-type'


def _to_naive_utc(dt: Optional[datetime]) -> Optional[datetime]:
    """google-auth Credentials.expiry requires timezone-naive UTC datetimes."""
    if dt is None:
        return None
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def _to_aware_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


class ConfigFromMongoDb(Config):
    """Represents the config stored in MongoDB"""

    def __init__(self, mongodb_client: MongoClient):
        """
        Constructs the ConfigFromMongoDbRepository

        Args:
            mongodb_client (MongoClient): The MongoDB client used to access the config
              database
        """
        self.__mongodb_client = mongodb_client
        self.__vector_store_collection = mongodb_client["photos_drive"][
            "vector_store_configs"
        ]

    def get_mongodb_client(self) -> MongoClient:
        """Returns the underlying MongoClient used for the config store."""
        return self.__mongodb_client

    @override
    def get_mongodb_configs(self) -> list[MongoDbConfig]:
        collection = self.__mongodb_client["photos_drive"]["mongodb_configs"]
        configs = []
        for document in collection.find({}):
            config = MongoDbConfig(
                id=document["_id"],
                name=document['name'],
                read_write_connection_string=document['read_write_connection_string'],
                read_only_connection_string=document['read_only_connection_string'],
            )
            configs.append(config)

        return configs

    @override
    def add_mongodb_config(self, request: AddMongoDbConfigRequest) -> MongoDbConfig:
        collection = self.__mongodb_client["photos_drive"]["mongodb_configs"]
        result = collection.insert_one(
            {
                "name": request.name,
                "read_write_connection_string": request.read_write_connection_string,
                "read_only_connection_string": request.read_only_connection_string,
            }
        )

        return MongoDbConfig(
            id=cast(ObjectId, result.inserted_id),
            name=request.name,
            read_write_connection_string=request.read_write_connection_string,
            read_only_connection_string=request.read_only_connection_string,
        )

    @override
    def update_mongodb_config(self, request: UpdateMongoDbConfigRequest):
        filter_query: Mapping = {"_id": request.id}
        set_query: Mapping = {"$set": {}}

        if request.new_name:
            set_query["$set"]['name'] = request.new_name

        if request.new_read_write_connection_string:
            set_query["$set"][
                'read_write_connection_string'
            ] = request.new_read_write_connection_string

        if request.new_read_only_connection_string:
            set_query["$set"][
                'read_only_connection_string'
            ] = request.new_read_only_connection_string

        collection = self.__mongodb_client["photos_drive"]["mongodb_configs"]
        result = collection.update_one(
            filter=filter_query, update=set_query, upsert=False
        )

        if result.matched_count != 1:
            raise ValueError(f"Unable to update MongoDB config {request.id}")

    @override
    def get_gphotos_configs(self) -> list[GPhotosConfig]:
        collection = self.__mongodb_client["photos_drive"]["gphotos_configs"]
        return [
            self.__parse_gphotos_config(document) for document in collection.find({})
        ]

    @override
    def get_gphotos_config_by_id(self, id: ObjectId) -> GPhotosConfig:
        collection = self.__mongodb_client["photos_drive"]["gphotos_configs"]
        document = collection.find_one({"_id": id})
        if document is None:
            raise ValueError(f"Cannot find GPhotos config {id}")
        return self.__parse_gphotos_config(document)

    @override
    def add_gphotos_config(self, request: AddGPhotosConfigRequest) -> GPhotosConfig:
        collection = self.__mongodb_client["photos_drive"]["gphotos_configs"]
        creds_doc: Dict[str, Any] = {
            "token": request.read_write_credentials.token,
            "refresh_token": request.read_write_credentials.refresh_token,
            "token_uri": request.read_write_credentials.token_uri,
            "client_id": request.read_write_credentials.client_id,
            "client_secret": request.read_write_credentials.client_secret,
        }
        expiry = _to_aware_utc(request.read_write_credentials.expiry)
        if expiry is not None:
            creds_doc["expires_at"] = expiry

        result = collection.insert_one(
            {
                "name": request.name,
                "read_write_credentials": creds_doc,
                "token_version": 0,
                "last_fencing_token": 0,
                "auth_status": "ACTIVE",
            }
        )

        return GPhotosConfig(
            id=cast(ObjectId, result.inserted_id),
            name=request.name,
            read_write_credentials=request.read_write_credentials,
            token_version=0,
            last_fencing_token=0,
            auth_status="ACTIVE",
        )

    @override
    def update_gphotos_config(self, request: UpdateGPhotosConfigRequest):
        filter_query: Dict[str, Any] = {"_id": request.id}
        set_fields: Dict[str, Any] = {}
        update_doc: Dict[str, Any] = {"$set": set_fields}

        if request.new_name:
            set_fields['name'] = request.new_name

        if request.new_read_write_credentials:
            creds_doc: Dict[str, Any] = {
                "token": request.new_read_write_credentials.token,
                "refresh_token": request.new_read_write_credentials.refresh_token,
                "token_uri": request.new_read_write_credentials.token_uri,
                "client_id": request.new_read_write_credentials.client_id,
                "client_secret": request.new_read_write_credentials.client_secret,
            }
            expiry = _to_aware_utc(request.new_read_write_credentials.expiry)
            if expiry is not None:
                creds_doc["expires_at"] = expiry

            set_fields['read_write_credentials'] = creds_doc
            set_fields['auth_status'] = "ACTIVE"
            update_doc["$inc"] = {"token_version": 1}

        collection = self.__mongodb_client["photos_drive"]["gphotos_configs"]
        result = collection.update_one(
            filter=filter_query, update=update_doc, upsert=False
        )

        if result.matched_count != 1:
            raise ValueError(f"Cannot find GPhotos config {request.id}")

    @override
    def commit_refreshed_credentials(
        self, request: CommitRefreshedCredentialsRequest
    ) -> bool:
        version_filter = self.__build_version_filter(request.expected_token_version)
        fencing_filter: Dict[str, Any] = {
            "$or": [
                {"last_fencing_token": {"$lt": request.fencing_token}},
                {"last_fencing_token": {"$exists": False}},
            ]
        }

        set_fields: Dict[str, Any] = {
            "read_write_credentials.token": request.new_credentials.token,
            "read_write_credentials.refresh_token": (
                request.new_credentials.refresh_token
            ),
            "read_write_credentials.token_uri": request.new_credentials.token_uri,
            "read_write_credentials.client_id": request.new_credentials.client_id,
            "read_write_credentials.client_secret": (
                request.new_credentials.client_secret
            ),
            "last_fencing_token": request.fencing_token,
            "auth_status": "ACTIVE",
        }
        update_doc: Dict[str, Any] = {
            "$set": set_fields,
            "$inc": {"token_version": 1},
        }
        expiry = _to_aware_utc(request.new_credentials.expiry)
        if expiry is not None:
            set_fields["read_write_credentials.expires_at"] = expiry
        else:
            update_doc["$unset"] = {"read_write_credentials.expires_at": ""}

        collection = self.__mongodb_client["photos_drive"]["gphotos_configs"]
        result = collection.update_one(
            filter={
                "_id": request.id,
                "$and": [version_filter, fencing_filter],
            },
            update=update_doc,
            upsert=False,
        )
        return result.modified_count == 1

    @override
    def mark_gphotos_reauth_required(
        self, request: MarkGPhotosReauthRequiredRequest
    ) -> None:
        version_filter = self.__build_version_filter(request.expected_token_version)
        collection = self.__mongodb_client["photos_drive"]["gphotos_configs"]
        collection.update_one(
            filter={"_id": request.id, **version_filter},
            update={"$set": {"auth_status": "REAUTH_REQUIRED"}},
            upsert=False,
        )

    @override
    def get_cloudinary_configs(self) -> list[CloudinaryConfig]:
        collection = self.__mongodb_client["photos_drive"]["cloudinary_configs"]
        return [
            self.__parse_cloudinary_config(document) for document in collection.find({})
        ]

    @override
    def get_cloudinary_config_by_id(self, id: ObjectId) -> CloudinaryConfig:
        collection = self.__mongodb_client["photos_drive"]["cloudinary_configs"]
        document = collection.find_one({"_id": id})
        if document is None:
            raise ValueError(f"Cannot find Cloudinary config {id}")
        return self.__parse_cloudinary_config(document)

    @override
    def add_cloudinary_config(
        self, request: AddCloudinaryConfigRequest
    ) -> CloudinaryConfig:
        collection = self.__mongodb_client["photos_drive"]["cloudinary_configs"]
        result = collection.insert_one(
            {
                "name": request.name,
                "cloud_name": request.cloud_name,
                "api_key": request.api_key,
                "api_secret": request.api_secret,
                "reserved_credits": float(request.reserved_credits),
            }
        )
        return CloudinaryConfig(
            id=cast(ObjectId, result.inserted_id),
            name=request.name,
            cloud_name=request.cloud_name,
            api_key=request.api_key,
            api_secret=request.api_secret,
            reserved_credits=float(request.reserved_credits),
        )

    @override
    def update_cloudinary_config(self, request: UpdateCloudinaryConfigRequest):
        set_fields: Dict[str, Any] = {}
        if request.new_name is not None:
            set_fields["name"] = request.new_name
        if request.new_cloud_name is not None:
            set_fields["cloud_name"] = request.new_cloud_name
        if request.new_api_key is not None:
            set_fields["api_key"] = request.new_api_key
        if request.new_api_secret is not None:
            set_fields["api_secret"] = request.new_api_secret
        if request.new_reserved_credits is not None:
            set_fields["reserved_credits"] = float(request.new_reserved_credits)

        collection = self.__mongodb_client["photos_drive"]["cloudinary_configs"]
        result = collection.update_one(
            filter={"_id": request.id},
            update={"$set": set_fields},
            upsert=False,
        )
        if result.matched_count != 1:
            raise ValueError(f"Cannot find Cloudinary config {request.id}")

    def __parse_cloudinary_config(
        self, document: Mapping[str, Any]
    ) -> CloudinaryConfig:
        raw_reserved = document.get("reserved_credits", 5.0)
        return CloudinaryConfig(
            id=document["_id"],
            name=document["name"],
            cloud_name=document["cloud_name"],
            api_key=document["api_key"],
            api_secret=document["api_secret"],
            reserved_credits=float(raw_reserved),
        )

    def __build_version_filter(self, expected_token_version: int) -> Dict[str, Any]:
        if expected_token_version == 0:
            return {
                "$or": [
                    {"token_version": 0},
                    {"token_version": {"$exists": False}},
                ]
            }
        return {"token_version": expected_token_version}

    def __parse_gphotos_config(self, document: Mapping[str, Any]) -> GPhotosConfig:
        raw_creds = document["read_write_credentials"]
        raw_expires_at = raw_creds.get("expires_at")
        naive_expiry = (
            _to_naive_utc(raw_expires_at)
            if isinstance(raw_expires_at, datetime)
            else None
        )

        read_write_credentials = Credentials(
            token=raw_creds["token"],
            refresh_token=raw_creds["refresh_token"],
            token_uri=raw_creds["token_uri"],
            client_id=raw_creds["client_id"],
            client_secret=raw_creds["client_secret"],
            expiry=naive_expiry,
        )

        raw_status = document.get("auth_status")
        auth_status: GPhotosAuthStatus = (
            "REAUTH_REQUIRED" if raw_status == "REAUTH_REQUIRED" else "ACTIVE"
        )
        raw_version = document.get("token_version", 0)
        raw_fencing = document.get("last_fencing_token", 0)

        return GPhotosConfig(
            id=document["_id"],
            name=document["name"],
            read_write_credentials=read_write_credentials,
            token_version=int(raw_version) if isinstance(raw_version, int) else 0,
            last_fencing_token=int(raw_fencing) if isinstance(raw_fencing, int) else 0,
            auth_status=auth_status,
        )

    @override
    def get_root_album_id(self) -> AlbumId:
        doc = self.__mongodb_client["photos_drive"]["root_album"].find_one({})

        if doc is None:
            raise ValueError("No root album ID!")

        return AlbumId(doc["client_id"], doc["object_id"])

    @override
    def set_root_album_id(self, album_id: AlbumId):
        filter_query: Mapping = {}
        set_query: Mapping = {
            "$set": {
                "client_id": album_id.client_id,
                "object_id": album_id.object_id,
            }
        }
        self.__mongodb_client["photos_drive"]["root_album"].update_one(
            filter=filter_query, update=set_query, upsert=True
        )

    @override
    def get_vector_store_configs(self) -> list[VectorStoreConfig]:
        configs: list[VectorStoreConfig] = []
        for doc in self.__vector_store_collection.find({}):
            if doc['type'] == MONGODB_VECTOR_STORE_TYPE:
                configs.append(self.__parse_mongodb_vector_store_config(doc))
        return configs

    def __parse_mongodb_vector_store_config(
        self, doc: Dict[str, Any]
    ) -> MongoDbVectorStoreConfig:
        return MongoDbVectorStoreConfig(
            id=doc["_id"],
            name=doc['name'],
            read_write_connection_string=doc['read_write_connection_string'],
            read_only_connection_string=doc['read_only_connection_string'],
        )

    @override
    def add_vector_store_config(
        self, request: AddVectorStoreConfigRequest
    ) -> VectorStoreConfig:
        if isinstance(request, AddMongoDbVectorStoreConfigRequest):
            return self.__add_mongodb_vector_store_config(request)
        else:
            raise NotImplementedError(
                f'Adding vector store config {type(request)} not supported'
            )

    def __add_mongodb_vector_store_config(
        self, request: AddMongoDbVectorStoreConfigRequest
    ) -> MongoDbVectorStoreConfig:
        result = self.__vector_store_collection.insert_one(
            {
                "name": request.name,
                "type": MONGODB_VECTOR_STORE_TYPE,
                "read_write_connection_string": request.read_write_connection_string,
                "read_only_connection_string": request.read_only_connection_string,
            }
        )

        return MongoDbVectorStoreConfig(
            id=cast(ObjectId, result.inserted_id),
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
                f'Updating vector store config {type(request)} not supported'
            )

    def __update_mongodb_vector_store_config(
        self, request: UpdateMongoDbVectorStoreConfigRequest
    ):
        filter_query: Mapping = {"_id": request.id}
        set_query: Mapping = {"$set": {}}

        if request.new_name:
            set_query["$set"]['name'] = request.new_name

        if request.new_read_write_connection_string:
            set_query["$set"][
                'read_write_connection_string'
            ] = request.new_read_write_connection_string

        if request.new_read_only_connection_string:
            set_query["$set"][
                'read_only_connection_string'
            ] = request.new_read_only_connection_string

        result = self.__vector_store_collection.update_one(
            filter=filter_query, update=set_query, upsert=False
        )

        if result.matched_count != 1:
            raise ValueError(
                f"Unable to update MongoDB Vector Store config {request.id}"
            )
