from typing import Dict

from bson.objectid import ObjectId

from photos_drive.shared.core.config.config import Config
from photos_drive.shared.core.storage.cloudinary.client import CloudinaryClient


class CloudinaryClientsRepository:
    """Repository holding all configured CloudinaryClient instances by config ID."""

    def __init__(self) -> None:
        self.__id_to_client: Dict[ObjectId, CloudinaryClient] = {}

    @staticmethod
    def build_from_config(config_repo: Config) -> "CloudinaryClientsRepository":
        repo = CloudinaryClientsRepository()
        for cloudinary_config in config_repo.get_cloudinary_configs():
            repo.add_cloudinary_client(
                cloudinary_config.id,
                CloudinaryClient(
                    name=cloudinary_config.name,
                    cloud_name=cloudinary_config.cloud_name,
                    api_key=cloudinary_config.api_key,
                    api_secret=cloudinary_config.api_secret,
                    reserved_credits=cloudinary_config.reserved_credits,
                ),
            )
        return repo

    def add_cloudinary_client(self, id: ObjectId, client: CloudinaryClient) -> None:
        if id in self.__id_to_client:
            raise ValueError(f"Cloudinary Client ID {str(id)} already exists")
        self.__id_to_client[id] = client

    def get_client_by_id(self, id: ObjectId) -> CloudinaryClient:
        if id not in self.__id_to_client:
            raise ValueError(f"Cannot find Cloudinary client {str(id)}")
        return self.__id_to_client[id]

    def get_all_clients(self) -> list[tuple[ObjectId, CloudinaryClient]]:
        return [(id, client) for id, client in self.__id_to_client.items()]
