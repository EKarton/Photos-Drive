from dataclasses import dataclass
from typing import Literal

StorageProvider = Literal["gphotos"]

GPHOTOS_STORAGE_PROVIDER: StorageProvider = "gphotos"


@dataclass(frozen=True)
class StorageQuota:
    """Usable storage capacity and current consumption in bytes."""

    limit: int
    usage: int
