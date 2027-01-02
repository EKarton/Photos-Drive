from datetime import datetime
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest

from bson.objectid import ObjectId

from photos_drive.shared.core.locks.cli_write_lock import CLI_WRITE_LOCK_KEY
from photos_drive.shared.core.locks.distributed_lock_from_mongodb import (
    DISTRIBUTED_LOCKS_COLLECTION,
)
from photos_drive.shared.core.testing.embedded_mongo import get_embedded_mongo_server


class _CapturedCliProcess:
    """Wraps a real CLI subprocess with non-blocking stdout/stderr streaming."""

    def __init__(self, module_path: str, args: list[str]) -> None:
        env = os.environ.copy()
        env["PYTHONUNBUFFERED"] = "1"
        bootstrap = f"from {module_path} import app; app()"
        self.proc: subprocess.Popen[bytes] = subprocess.Popen(
            [sys.executable, "-u", "-c", bootstrap, *args],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            env=env,
        )
        self._lock = threading.Lock()
        self._chunks: list[str] = []
        self._reader_thread = threading.Thread(
            target=self._drain_output,
            daemon=True,
        )
        self._reader_thread.start()

    def _drain_output(self) -> None:
        assert self.proc.stdout is not None
        fd = self.proc.stdout.fileno()
        while True:
            chunk = os.read(fd, 4096)
            if not chunk:
                break
            text = chunk.decode("utf-8", errors="replace")
            with self._lock:
                self._chunks.append(text)

    @property
    def pid(self) -> int:
        return self.proc.pid

    def output(self) -> str:
        with self._lock:
            return "".join(self._chunks)

    def poll(self) -> int | None:
        return self.proc.poll()

    def send_input(self, text: str) -> None:
        assert self.proc.stdin is not None
        self.proc.stdin.write(text.encode("utf-8"))
        self.proc.stdin.flush()

    def wait_for_output(self, substring: str, timeout: float = 15.0) -> str:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            current = self.output()
            if substring in current:
                return current
            if self.proc.poll() is not None:
                self._reader_thread.join(timeout=1.0)
                final = self.output()
                if substring in final:
                    return final
                raise AssertionError(
                    f"Process (pid={self.pid}) exited early with code "
                    f"{self.proc.returncode} before printing {substring!r}.\n"
                    f"Output:\n{final}"
                )
            time.sleep(0.05)

        raise TimeoutError(
            f"Timed out waiting for {substring!r} from pid={self.pid}.\n"
            f"Output so far:\n{self.output()}"
        )

    def wait(self, timeout: float = 15.0) -> int:
        code = self.proc.wait(timeout=timeout)
        self._reader_thread.join(timeout=2.0)
        return code

    def terminate_safely(self) -> None:
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5.0)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=5.0)
        if self.proc.stdin is not None and not self.proc.stdin.closed:
            self.proc.stdin.close()
        self._reader_thread.join(timeout=1.0)


class TestCliCommandLockingE2E(unittest.TestCase):
    """
    End-to-end tests spawning real CLI subprocesses to verify that:
      - Two competing mutating commands (`clean` vs `teardown`, `clean` vs `clean`)
        cannot execute simultaneously and serialize cleanly via the `cli_write` lock.
      - Two non-competing read-only commands (`config view`, `usage`) can execute
        simultaneously with each other AND while a mutating command holds `cli_write`.
    """

    def setUp(self) -> None:
        self.server = get_embedded_mongo_server()
        self.mongo_uri = self.server.get_connection_url()
        self.mongo_client = self.server.get_client()
        self.db = self.mongo_client["photos_drive"]
        self._clean_database()
        self._processes: list[_CapturedCliProcess] = []

    def tearDown(self) -> None:
        for proc in self._processes:
            proc.terminate_safely()
        self._clean_database()

    def _clean_database(self) -> None:
        for collection_name in (
            "mongodb_configs",
            "gphotos_configs",
            "vector_store_configs",
            "root_album",
            "albums",
            "media_items",
            "map_cells",
            DISTRIBUTED_LOCKS_COLLECTION,
        ):
            self.db[collection_name].delete_many({})

    def _spawn(self, module_path: str, args: list[str]) -> _CapturedCliProcess:
        proc = _CapturedCliProcess(module_path, args)
        self._processes.append(proc)
        return proc

    def _seed_mongodb_environment(self) -> tuple[ObjectId, ObjectId, ObjectId]:
        mongo_config_id = ObjectId()
        root_album_object_id = ObjectId()
        extra_album_object_id = ObjectId()

        self.db["mongodb_configs"].insert_one(
            {
                "_id": mongo_config_id,
                "name": "TestMongoShard",
                "read_write_connection_string": self.mongo_uri,
                "read_only_connection_string": self.mongo_uri,
            }
        )
        self.db["root_album"].insert_one(
            {
                "_id": ObjectId(),
                "client_id": mongo_config_id,
                "object_id": root_album_object_id,
            }
        )
        self.db["albums"].insert_many(
            [
                {
                    "_id": root_album_object_id,
                    "name": "Root",
                    "parent_album_id": None,
                },
                {
                    "_id": extra_album_object_id,
                    "name": "Vacation",
                    "parent_album_id": f"{mongo_config_id}:{root_album_object_id}",
                },
            ]
        )
        return mongo_config_id, root_album_object_id, extra_album_object_id

    def test_mongodb_competing_commands_block_while_non_competing_commands_run_concurrently(  # noqa: E501
        self,
    ) -> None:
        _, root_album_id, extra_album_id = self._seed_mongodb_environment()

        # 1. Start competing Command #1 (`clean`), which acquires `cli_write` and pauses
        #    at its confirmation prompt while still holding the lock.
        clean_proc = self._spawn(
            "photos_drive.cli.commands.clean",
            ["--config-mongodb", self.mongo_uri],
        )
        clean_proc.wait_for_output("Is this correct? (Y/N): ")

        lock_doc = self.db[DISTRIBUTED_LOCKS_COLLECTION].find_one(
            {"_id": CLI_WRITE_LOCK_KEY}
        )
        assert lock_doc is not None
        self.assertEqual(lock_doc["metadata"]["command"], "clean")
        self.assertEqual(lock_doc["metadata"]["pid"], clean_proc.pid)

        # 2. Start competing Command #2 (`teardown`) and immediately confirm its prompt.
        #    It must block waiting for `clean` instead of running concurrently.
        teardown_proc = self._spawn(
            "photos_drive.cli.commands.teardown",
            ["--config-mongodb", self.mongo_uri],
        )
        teardown_proc.wait_for_output(
            "Do you want to delete everything this tool has ever created? (Y/N): "
        )
        teardown_proc.send_input("y\n")
        teardown_proc.wait_for_output(
            f"Another CLI command ('clean', pid={clean_proc.pid}"
        )
        teardown_proc.wait_for_output("Waiting for it to finish...")

        # Verify `teardown` is blocked and has NOT mutated the database yet.
        self.assertIsNone(teardown_proc.poll())
        self.assertIsNotNone(self.db["albums"].find_one({"_id": extra_album_id}))

        # 3. Simultaneously run TWO non-competing commands (`config view` and `usage`)
        #    at the same time while `clean` still holds `cli_write` and `teardown` is
        #    blocked. Both must succeed immediately without waiting.
        view_proc = self._spawn(
            "photos_drive.cli.commands.config",
            ["view", "--config-mongodb", self.mongo_uri],
        )
        usage_proc = self._spawn(
            "photos_drive.cli.commands.usage",
            ["--config-mongodb", self.mongo_uri],
        )

        self.assertEqual(view_proc.wait(), 0)
        self.assertEqual(usage_proc.wait(), 0)
        self.assertIn("Metadata and Maps Database accounts:", view_proc.output())
        self.assertIn("TestMongoShard", view_proc.output())
        self.assertIn("MongoDB accounts", usage_proc.output())
        self.assertIn("TestMongoShard", usage_proc.output())

        # Competing `teardown` is STILL blocked because `clean` has not exited yet.
        self.assertIsNone(teardown_proc.poll())
        self.assertIsNotNone(self.db["albums"].find_one({"_id": extra_album_id}))

        # 4. Finish `clean`; it releases `cli_write`, allowing `teardown` to acquire
        #    the lock, run its deletion, and exit cleanly.
        clean_proc.send_input("n\n")
        self.assertEqual(clean_proc.wait(), 0)
        self.assertIn("Operation cancelled.", clean_proc.output())

        self.assertEqual(teardown_proc.wait(), 0)
        # Non-root album was deleted by `teardown`; root album remains intact.
        self.assertIsNone(self.db["albums"].find_one({"_id": extra_album_id}))
        self.assertIsNotNone(self.db["albums"].find_one({"_id": root_album_id}))

        # Lock document is cleanly released after both competing commands complete.
        released_lock = self.db[DISTRIBUTED_LOCKS_COLLECTION].find_one(
            {"_id": CLI_WRITE_LOCK_KEY}
        )
        assert released_lock is not None
        self.assertIsNone(released_lock["owner"])
        self.assertEqual(released_lock["expires_at"], datetime(1970, 1, 1))
        self.assertEqual(released_lock["fencing_token"], 2)

    def test_config_file_competing_commands_block_while_non_competing_commands_run_concurrently(  # noqa: E501
        self,
    ) -> None:
        mongo_config_id, root_album_id, _ = self._seed_mongodb_environment()

        with tempfile.TemporaryDirectory() as tmpdir:
            ini_path = os.path.join(tmpdir, "config.ini")
            root_section_id = ObjectId()
            with open(ini_path, "w", encoding="utf-8") as f:
                f.write(
                    f"[{mongo_config_id}]\n"
                    "type = mongodb_config\n"
                    "name = LocalIniShard\n"
                    f"read_write_connection_string = {self.mongo_uri}\n"
                    f"read_only_connection_string = {self.mongo_uri}\n"
                    "\n"
                    f"[{root_section_id}]\n"
                    "type = root_album\n"
                    f"client_id = {mongo_config_id}\n"
                    f"object_id = {root_album_id}\n"
                )

            # 1. Start competing Command #1 (`clean`) using --config-file.
            clean_1 = self._spawn(
                "photos_drive.cli.commands.clean",
                ["--config-file", ini_path],
            )
            clean_1.wait_for_output("Is this correct? (Y/N): ")

            owner_file = os.path.join(
                f"{ini_path}.{CLI_WRITE_LOCK_KEY}.lock", "owner.json"
            )
            with open(owner_file, "r", encoding="utf-8") as f:
                owner_data = json.load(f)
            self.assertEqual(owner_data["metadata"]["command"], "clean")
            self.assertEqual(owner_data["metadata"]["pid"], clean_1.pid)

            # 2. Start competing Command #2 (a second `clean`) with "n\n" pre-queued.
            #    It must block on the file lock instead of running concurrently.
            clean_2 = self._spawn(
                "photos_drive.cli.commands.clean",
                ["--config-file", ini_path],
            )
            clean_2.send_input("n\n")
            clean_2.wait_for_output(f"Another CLI command ('clean', pid={clean_1.pid}")
            clean_2.wait_for_output("Waiting for it to finish...")
            self.assertIsNone(clean_2.poll())
            self.assertNotIn("Is this correct? (Y/N): ", clean_2.output())

            # 3. Simultaneously run two non-competing commands (`config view` + `usage`)
            #    against the same config.ini while `clean_1` holds the lock.
            view_proc = self._spawn(
                "photos_drive.cli.commands.config",
                ["view", "--config-file", ini_path],
            )
            usage_proc = self._spawn(
                "photos_drive.cli.commands.usage",
                ["--config-file", ini_path],
            )

            self.assertEqual(view_proc.wait(), 0)
            self.assertEqual(usage_proc.wait(), 0)
            self.assertIn("LocalIniShard", view_proc.output())
            self.assertIn("LocalIniShard", usage_proc.output())

            # `clean_2` is STILL blocked waiting on `clean_1`.
            self.assertIsNone(clean_2.poll())
            self.assertNotIn("Is this correct? (Y/N): ", clean_2.output())

            # 4. Release `clean_1`; `clean_2` then acquires the lock and finishes.
            clean_1.send_input("n\n")
            self.assertEqual(clean_1.wait(), 0)
            self.assertIn("Operation cancelled.", clean_1.output())

            self.assertEqual(clean_2.wait(), 0)
            self.assertIn("Is this correct? (Y/N): ", clean_2.output())
            self.assertIn("Operation cancelled.", clean_2.output())
            self.assertFalse(os.path.exists(f"{ini_path}.{CLI_WRITE_LOCK_KEY}.lock"))

    def test_two_non_competing_commands_run_simultaneously_without_acquiring_write_lock(
        self,
    ) -> None:
        self._seed_mongodb_environment()

        # Launch two non-competing commands at the exact same time.
        view_proc = self._spawn(
            "photos_drive.cli.commands.config",
            ["view", "--config-mongodb", self.mongo_uri],
        )
        usage_proc = self._spawn(
            "photos_drive.cli.commands.usage",
            ["--config-mongodb", self.mongo_uri],
        )

        # Both start and overlap without ever touching the `cli_write` lock.
        self.assertEqual(view_proc.wait(), 0)
        self.assertEqual(usage_proc.wait(), 0)
        self.assertIn("TestMongoShard", view_proc.output())
        self.assertIn("TestMongoShard", usage_proc.output())
        self.assertNotIn("Waiting for it to finish", view_proc.output())
        self.assertNotIn("Waiting for it to finish", usage_proc.output())
        self.assertEqual(self.db[DISTRIBUTED_LOCKS_COLLECTION].count_documents({}), 0)
