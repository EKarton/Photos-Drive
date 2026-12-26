from concurrent.futures import ThreadPoolExecutor
import configparser
from datetime import datetime, timedelta, timezone
import functools
import json
import os
import tempfile
import threading
import time
import unittest
from unittest.mock import MagicMock, Mock

from google.auth.exceptions import RefreshError
from google.auth.transport.requests import (
    AuthorizedSession,
)
from google.auth.transport.requests import Request as GoogleAuthRequest
from google.oauth2.credentials import Credentials
import requests_mock

from photos_drive.shared.core.config.config import (
    AddGPhotosConfigRequest,
    CommitRefreshedCredentialsRequest,
    UpdateGPhotosConfigRequest,
)
from photos_drive.shared.core.config.config_from_file import ConfigFromFile
from photos_drive.shared.core.config.config_from_mongodb import ConfigFromMongoDb
from photos_drive.shared.core.config.inmemory_config import InMemoryConfig
from photos_drive.shared.core.locks.distributed_lock import DistributedLockLease
from photos_drive.shared.core.locks.distributed_lock_from_file import (
    DistributedLockFromFile,
)
from photos_drive.shared.core.locks.distributed_lock_from_mongodb import (
    DistributedLockFromMongoDb,
)
from photos_drive.shared.core.locks.inmemory_distributed_lock import (
    InMemoryDistributedLockStore,
)
from photos_drive.shared.core.storage.gphotos.clients_repository import (
    GPhotosClientsRepository,
)
from photos_drive.shared.core.storage.gphotos.token_refresh_coordinator import (
    CoordinatedCredentials,
    ReauthRequiredError,
    TokenRefreshCoordinator,
    TokenRefreshTimeoutError,
)
from photos_drive.shared.core.testing import create_mock_mongo_client


def _make_token_response(
    access_token: str,
    refresh_token: str | None = None,
    expires_in: int = 3600,
) -> Mock:
    payload: dict[str, object] = {
        "access_token": access_token,
        "expires_in": expires_in,
    }
    if refresh_token is not None:
        payload["refresh_token"] = refresh_token
    response = Mock()
    response.status = 200
    response.headers = {}
    response.data = json.dumps(payload).encode("utf-8")
    return response


class TestTokenRefreshCoordinator(unittest.TestCase):
    def setUp(self):
        self.config = InMemoryConfig()
        self.lock_store = InMemoryDistributedLockStore()
        self.account = self.config.add_gphotos_config(
            AddGPhotosConfigRequest(
                name="acct@gmail.com",
                read_write_credentials=Credentials(
                    token="old_access",
                    refresh_token="old_refresh",
                    token_uri="https://oauth2.googleapis.com/token",
                    client_id="cid",
                    client_secret="csec",
                    expiry=datetime.now(timezone.utc).replace(tzinfo=None)
                    - timedelta(seconds=60),
                ),
            )
        )

    def test_eight_thread_storm_collapses_to_single_upstream_refresh(self):
        coordinator = TokenRefreshCoordinator(
            config_repo=self.config,
            lock_store=self.lock_store,
            proactive_jitter_seconds=0.0,
        )
        creds = CoordinatedCredentials(self.account.id, self.account, coordinator)

        call_count = 0
        count_lock = threading.Lock()

        def fake_request(*args, **kwargs):
            nonlocal call_count
            time.sleep(0.05)
            with count_lock:
                call_count += 1
                num = call_count
            return _make_token_response(
                access_token=f"fresh_access_{num}",
                refresh_token=f"fresh_refresh_{num}",
                expires_in=3600,
            )

        barrier = threading.Barrier(8)

        def worker():
            headers: dict[str, str] = {}
            barrier.wait()
            creds.before_request(fake_request, "GET", "https://example.com", headers)
            return headers["authorization"]

        with ThreadPoolExecutor(max_workers=8) as pool:
            auth_headers = list(pool.map(lambda _: worker(), range(8)))

        self.assertEqual(call_count, 1)
        self.assertEqual(auth_headers, ["Bearer fresh_access_1"] * 8)
        self.assertEqual(creds.token_version, 1)
        assert creds.expiry is not None
        self.assertIsNone(creds.expiry.tzinfo)
        self.assertFalse(creds.expired)

        saved = self.config.get_gphotos_config_by_id(self.account.id)
        self.assertEqual(saved.token_version, 1)
        self.assertEqual(saved.last_fencing_token, 1)
        self.assertEqual(saved.read_write_credentials.token, "fresh_access_1")
        self.assertEqual(saved.read_write_credentials.refresh_token, "fresh_refresh_1")

    def test_reactive_401_failed_version_guard_prevents_second_refresh(self):
        # Start with a non-expired token (v0).
        future_naive = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(
            hours=1
        )
        self.config.update_gphotos_config(
            UpdateGPhotosConfigRequest(
                id=self.account.id,
                new_read_write_credentials=Credentials(
                    token="v1_token",
                    refresh_token="v1_refresh",
                    token_uri="https://oauth2.googleapis.com/token",
                    client_id="cid",
                    client_secret="csec",
                    expiry=future_naive,
                ),
            )
        )
        fresh_cfg = self.config.get_gphotos_config_by_id(self.account.id)
        coordinator = TokenRefreshCoordinator(
            config_repo=self.config,
            lock_store=self.lock_store,
            proactive_jitter_seconds=0.0,
        )
        creds = CoordinatedCredentials(self.account.id, fresh_cfg, coordinator)

        refresh_calls = 0

        def fake_request(*args, **kwargs):
            nonlocal refresh_calls
            refresh_calls += 1
            return _make_token_response(
                access_token="v2_token",
                refresh_token="v2_refresh",
                expires_in=3600,
            )

        # Both threads run before_request on v1 before either receives 401.
        start_barrier = threading.Barrier(2)
        t1_done = threading.Event()
        thread_tokens: dict[str, str] = {}

        def thread_one():
            h: dict[str, str] = {}
            creds.before_request(fake_request, "GET", "https://example.com", h)
            start_barrier.wait()
            creds.refresh(fake_request)
            h2: dict[str, str] = {}
            creds.apply(h2)
            thread_tokens["t1"] = h2["authorization"]
            t1_done.set()

        def thread_two():
            h: dict[str, str] = {}
            creds.before_request(fake_request, "GET", "https://example.com", h)
            start_barrier.wait()
            t1_done.wait(timeout=5)
            # Thread 2 also received 401 for v1, so it calls refresh();
            # Layer 1 failed_version guard must adopt v2 with 0 extra refreshes!
            creds.refresh(fake_request)
            h2: dict[str, str] = {}
            creds.apply(h2)
            thread_tokens["t2"] = h2["authorization"]

        t1 = threading.Thread(target=thread_one)
        t2 = threading.Thread(target=thread_two)
        t1.start()
        t2.start()
        t1.join(timeout=5)
        t2.join(timeout=5)

        self.assertEqual(refresh_calls, 1)
        self.assertEqual(thread_tokens["t1"], "Bearer v2_token")
        self.assertEqual(thread_tokens["t2"], "Bearer v2_token")

    def test_proactive_refresh_triggers_within_margin(self):
        # Token expires in 2 minutes (inside the 5-minute proactive margin).
        near_expiry = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(
            minutes=2
        )
        self.config.update_gphotos_config(
            UpdateGPhotosConfigRequest(
                id=self.account.id,
                new_read_write_credentials=Credentials(
                    token="expiring_soon",
                    refresh_token="rt1",
                    token_uri="https://oauth2.googleapis.com/token",
                    client_id="cid",
                    client_secret="csec",
                    expiry=near_expiry,
                ),
            )
        )
        cfg = self.config.get_gphotos_config_by_id(self.account.id)
        coordinator = TokenRefreshCoordinator(
            config_repo=self.config,
            lock_store=self.lock_store,
            proactive_jitter_seconds=0.0,
        )
        creds = CoordinatedCredentials(self.account.id, cfg, coordinator)

        mock_request = Mock(
            return_value=_make_token_response(
                access_token="proactive_new", expires_in=3600
            )
        )
        headers: dict[str, str] = {}
        creds.before_request(mock_request, "GET", "https://example.com", headers)

        self.assertEqual(headers["authorization"], "Bearer proactive_new")
        self.assertEqual(mock_request.call_count, 1)
        self.assertEqual(creds.refresh_token, "rt1")

    def test_two_independent_file_repos_collide_and_share_single_refresh(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            config_path = os.path.join(tmpdir, "config.ini")
            with open(config_path, "w", encoding="utf-8") as f:
                f.write("")

            cfg1 = ConfigFromFile(config_path)
            added = cfg1.add_gphotos_config(
                AddGPhotosConfigRequest(
                    name="shared@gmail.com",
                    read_write_credentials=Credentials(
                        token="stale_at",
                        refresh_token="rt_v0",
                        token_uri="https://oauth2.googleapis.com/token",
                        client_id="cid",
                        client_secret="csec",
                        expiry=datetime(2020, 1, 1),
                    ),
                )
            )
            cfg2 = ConfigFromFile(config_path)

            repo1 = GPhotosClientsRepository.build_from_config(cfg1)
            repo2 = GPhotosClientsRepository.build_from_config(cfg2)

            call_count = 0
            count_lock = threading.Lock()
            barrier = threading.Barrier(2)

            def fake_request(*args, **kwargs):
                nonlocal call_count
                time.sleep(0.08)
                with count_lock:
                    call_count += 1
                return _make_token_response(
                    access_token="shared_fresh_at",
                    refresh_token="rt_v1",
                    expires_in=3600,
                )

            def invoke_repo(repo: GPhotosClientsRepository) -> str:
                client = repo.get_client_by_id(added.id)
                headers: dict[str, str] = {}
                barrier.wait()
                client.session().credentials.before_request(
                    fake_request, "GET", "https://example.com", headers
                )
                return headers["authorization"]

            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(invoke_repo, [repo1, repo2]))

            self.assertEqual(call_count, 1)
            self.assertEqual(
                results, ["Bearer shared_fresh_at", "Bearer shared_fresh_at"]
            )

            # Cross-language INI parity check: canonical keys written for Node Web API.
            parser = configparser.ConfigParser()
            parser.read(config_path)
            section = parser[str(added.id)]
            self.assertEqual(section["read_write_token"], "shared_fresh_at")
            self.assertEqual(section["read_write_refresh_token"], "rt_v1")
            self.assertEqual(section["token_version"], "1")
            self.assertEqual(section["last_fencing_token"], "1")
            self.assertEqual(section["auth_status"], "ACTIVE")
            self.assertTrue(section["read_write_expires_at"].endswith("Z"))

            # Cross-language lock file parity check (camelCase owner.json for Web API).
            file_lock = DistributedLockFromFile(config_path)
            lock_key = f"token_refresh:{added.id}"
            lease = file_lock.try_acquire(lock_key, owner="parity-test", ttl_seconds=30)
            assert lease is not None
            try:
                owner_json_path = os.path.join(
                    f"{config_path}.token_refresh_{added.id}.lock", "owner.json"
                )
                with open(owner_json_path, "r", encoding="utf-8") as f:
                    owner_doc = json.load(f)
                self.assertEqual(owner_doc["owner"], "parity-test")
                self.assertGreaterEqual(owner_doc["fencingToken"], 2)
                self.assertIn("acquiredAt", owner_doc)
                self.assertIn("expiresAt", owner_doc)
            finally:
                file_lock.release(
                    lock_key, owner="parity-test", fencing_token=lease.fencing_token
                )

    def test_two_independent_mongodb_coordinators_collide_and_share_single_refresh(
        self,
    ):
        mongo_client = create_mock_mongo_client()
        try:
            config_repo = ConfigFromMongoDb(mongo_client)
            added = config_repo.add_gphotos_config(
                AddGPhotosConfigRequest(
                    name="mongo@gmail.com",
                    read_write_credentials=Credentials(
                        token="stale_mongo_at",
                        refresh_token="mongo_rt_0",
                        token_uri="https://oauth2.googleapis.com/token",
                        client_id="cid",
                        client_secret="csec",
                        expiry=datetime(2020, 1, 1),
                    ),
                )
            )
            lock_store_1 = DistributedLockFromMongoDb(mongo_client)
            lock_store_2 = DistributedLockFromMongoDb(mongo_client)
            coord1 = TokenRefreshCoordinator(
                config_repo, lock_store_1, proactive_jitter_seconds=0.0
            )
            coord2 = TokenRefreshCoordinator(
                config_repo, lock_store_2, proactive_jitter_seconds=0.0
            )
            coord1.register_account(added)
            coord2.register_account(added)

            calls = 0
            lock = threading.Lock()
            barrier = threading.Barrier(2)

            def fake_request(*args, **kwargs):
                nonlocal calls
                time.sleep(0.08)
                with lock:
                    calls += 1
                return _make_token_response(
                    access_token="mongo_fresh_at",
                    refresh_token="mongo_rt_1",
                    expires_in=3600,
                )

            def run(coord: TokenRefreshCoordinator) -> str:
                barrier.wait()
                snap = coord.get_valid_credentials(added.id, fake_request)
                assert snap.credentials.token is not None
                return snap.credentials.token

            with ThreadPoolExecutor(max_workers=2) as pool:
                tokens = list(pool.map(run, [coord1, coord2]))

            self.assertEqual(calls, 1)
            self.assertEqual(tokens, ["mongo_fresh_at", "mongo_fresh_at"])
            stored = config_repo.get_gphotos_config_by_id(added.id)
            self.assertEqual(stored.token_version, 1)
            self.assertEqual(stored.last_fencing_token, 1)
            self.assertEqual(stored.read_write_credentials.refresh_token, "mongo_rt_1")
        finally:
            mongo_client.close()

    def test_invalid_grant_marks_reauth_required_and_heals_after_reauthorize(self):
        fake_mono = [100.0]
        coordinator = TokenRefreshCoordinator(
            config_repo=self.config,
            lock_store=self.lock_store,
            reauth_recheck_cooldown_seconds=5.0,
            proactive_jitter_seconds=0.0,
            monotonic_fn=lambda: fake_mono[0],
        )
        creds = CoordinatedCredentials(self.account.id, self.account, coordinator)

        def fail_invalid_grant(*args, **kwargs):
            raise RefreshError(
                "invalid_grant: Token has been expired or revoked.",
                {"error": "invalid_grant"},
            )

        with self.assertRaises(ReauthRequiredError):
            creds.refresh(fail_invalid_grant)

        saved = self.config.get_gphotos_config_by_id(self.account.id)
        self.assertEqual(saved.auth_status, "REAUTH_REQUIRED")

        # Within 5s cooldown, fails fast without querying DB even if healed early.
        fake_mono[0] = 102.0
        with self.assertRaises(ReauthRequiredError):
            creds.before_request(Mock(), "GET", "https://example.com", {})

        # User runs `photos_drive_cli config reauthorize gphotos`.
        self.config.update_gphotos_config(
            UpdateGPhotosConfigRequest(
                id=self.account.id,
                new_read_write_credentials=Credentials(
                    token="reauthed_token",
                    refresh_token="reauthed_rt",
                    token_uri="https://oauth2.googleapis.com/token",
                    client_id="cid",
                    client_secret="csec",
                    expiry=datetime.now(timezone.utc).replace(tzinfo=None)
                    + timedelta(hours=1),
                ),
            )
        )

        # After 5s cooldown elapses, coordinator detects ACTIVE + higher version!
        fake_mono[0] = 106.0
        headers: dict[str, str] = {}
        creds.before_request(Mock(), "GET", "https://example.com", headers)
        self.assertEqual(headers["authorization"], "Bearer reauthed_token")
        self.assertEqual(creds.token_version, 1)

    def test_transient_error_releases_lock_immediately_without_marking_reauth(self):
        coordinator = TokenRefreshCoordinator(
            config_repo=self.config,
            lock_store=self.lock_store,
            proactive_jitter_seconds=0.0,
        )
        creds = CoordinatedCredentials(self.account.id, self.account, coordinator)

        failing_req = Mock(side_effect=ConnectionError("503 Service Unavailable"))
        with self.assertRaises(ConnectionError):
            creds.refresh(failing_req)

        # Must still be ACTIVE and lock must be released immediately.
        saved = self.config.get_gphotos_config_by_id(self.account.id)
        self.assertEqual(saved.auth_status, "ACTIVE")
        lock_info = self.lock_store.get_lock_info(f"token_refresh:{self.account.id}")
        assert lock_info is not None
        self.assertIsNone(lock_info.owner)

        # Next attempt succeeds right away.
        ok_req = Mock(return_value=_make_token_response("recovered_at", "recovered_rt"))
        creds.refresh(ok_req)
        self.assertEqual(creds.token, "recovered_at")

    def test_zombie_fencing_rejection_adopts_winner_credentials(self):
        coordinator = TokenRefreshCoordinator(
            config_repo=self.config,
            lock_store=self.lock_store,
            proactive_jitter_seconds=0.0,
        )
        creds = CoordinatedCredentials(self.account.id, self.account, coordinator)

        def slow_zombie_request(*args, **kwargs):
            # Simulate another process winning a higher fencing token (2) and
            # committing token_version=1 while we were stalled in upstream HTTP.
            self.config.commit_refreshed_credentials(
                CommitRefreshedCredentialsRequest(
                    id=self.account.id,
                    expected_token_version=0,
                    fencing_token=2,
                    new_credentials=Credentials(
                        token="winner_token",
                        refresh_token="winner_rt",
                        token_uri="https://oauth2.googleapis.com/token",
                        client_id="cid",
                        client_secret="csec",
                        expiry=datetime.now(timezone.utc).replace(tzinfo=None)
                        + timedelta(hours=1),
                    ),
                )
            )
            return _make_token_response("zombie_token", "zombie_rt")

        creds.refresh(slow_zombie_request)

        # Zombie commit must have been rejected; local credentials adopted winner.
        self.assertEqual(creds.token, "winner_token")
        self.assertEqual(creds.refresh_token, "winner_rt")
        saved = self.config.get_gphotos_config_by_id(self.account.id)
        self.assertEqual(saved.read_write_credentials.token, "winner_token")
        self.assertEqual(saved.last_fencing_token, 2)

    def test_timeout_when_lock_held_past_max_wait(self):
        # Hold the lock externally so coordinator cannot acquire it.
        lease = self.lock_store.try_acquire(
            f"token_refresh:{self.account.id}", owner="other-node", ttl_seconds=60
        )
        assert lease is not None

        fake_mono = [0.0]

        def fake_sleep(seconds: float):
            fake_mono[0] += max(seconds, 0.05)

        coordinator = TokenRefreshCoordinator(
            config_repo=self.config,
            lock_store=self.lock_store,
            max_wait_seconds=0.2,
            initial_poll_seconds=0.05,
            max_poll_seconds=0.1,
            monotonic_fn=lambda: fake_mono[0],
            sleep_fn=fake_sleep,
        )
        creds = CoordinatedCredentials(self.account.id, self.account, coordinator)

        with self.assertRaises(TokenRefreshTimeoutError):
            creds.refresh(Mock())

    def test_insufficient_headroom_reacquires_before_calling_upstream(self):
        # Simulate a GC/clock stall between try_acquire and headroom check on first try.
        fake_mono = [100.0]
        acquire_count = 0

        def stalling_try_acquire(lock_key, owner, ttl_seconds, metadata=None):
            nonlocal acquire_count
            acquire_count += 1
            acquired_at = fake_mono[0]
            if acquire_count == 1:
                # Advance monotonic clock by 20s -> only 10s left (< 15s headroom).
                fake_mono[0] += 20.0
            return DistributedLockLease(
                lock_key=lock_key,
                owner=owner,
                fencing_token=acquire_count,
                acquired_at_monotonic=acquired_at,
                expires_at=datetime.now(timezone.utc) + timedelta(seconds=ttl_seconds),
                metadata=metadata,
            )

        mock_store = MagicMock(wraps=self.lock_store)
        mock_store.try_acquire.side_effect = stalling_try_acquire
        mock_store.release.return_value = None

        coordinator = TokenRefreshCoordinator(
            config_repo=self.config,
            lock_store=mock_store,
            lock_ttl_seconds=30,
            lock_headroom_seconds=15.0,
            monotonic_fn=lambda: fake_mono[0],
            sleep_fn=lambda s: fake_mono.__setitem__(0, fake_mono[0] + s),
        )
        creds = CoordinatedCredentials(self.account.id, self.account, coordinator)
        mock_req = Mock(return_value=_make_token_response("after_reacquire"))
        creds.refresh(mock_req)

        self.assertEqual(acquire_count, 2)
        self.assertEqual(mock_req.call_count, 1)
        self.assertEqual(creds.token, "after_reacquire")

    def test_real_google_auth_request_gets_explicit_timeout(self):
        coordinator = TokenRefreshCoordinator(
            config_repo=self.config,
            lock_store=self.lock_store,
            http_timeout_seconds=10.0,
            proactive_jitter_seconds=0.0,
        )
        creds = CoordinatedCredentials(self.account.id, self.account, coordinator)

        observed_timeouts: list[object] = []

        class RecordingGoogleAuthRequest(GoogleAuthRequest):
            def __call__(self, *args, **kwargs):
                observed_timeouts.append(kwargs.get("timeout"))
                return _make_token_response("timeout_checked_at")

        creds.refresh(RecordingGoogleAuthRequest())

        self.assertEqual(observed_timeouts, [10.0])
        self.assertEqual(creds.token, "timeout_checked_at")

    def test_authorized_session_partial_timeout_is_clamped_and_401_storm_coalesces(
        self,
    ):
        # Start with a non-expired token (v1) that Google rejects with 401.
        future_naive = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(
            hours=1
        )
        self.config.update_gphotos_config(
            UpdateGPhotosConfigRequest(
                id=self.account.id,
                new_read_write_credentials=Credentials(
                    token="revoked_access",
                    refresh_token="rt_v1",
                    token_uri="https://oauth2.googleapis.com/token",
                    client_id="cid",
                    client_secret="csec",
                    expiry=future_naive,
                ),
            )
        )
        fresh_cfg = self.config.get_gphotos_config_by_id(self.account.id)
        coordinator = TokenRefreshCoordinator(
            config_repo=self.config,
            lock_store=self.lock_store,
            http_timeout_seconds=10.0,
            proactive_jitter_seconds=0.0,
        )
        creds = CoordinatedCredentials(self.account.id, fresh_cfg, coordinator)
        session = AuthorizedSession(creds)

        # Also directly verify functools.partial(GoogleAuthRequest, timeout=120)
        # (which AuthorizedSession passes internally) gets clamped to <= 10.0s.
        observed_partial_timeouts: list[object] = []

        class PartialRecordingRequest(GoogleAuthRequest):
            def __call__(self, *args, **kwargs):
                observed_partial_timeouts.append(kwargs.get("timeout"))
                return _make_token_response("partial_clamped_at", expires_in=3600)

        partial_req = functools.partial(PartialRecordingRequest(), timeout=120)
        creds.refresh(partial_req)
        self.assertEqual(observed_partial_timeouts, [10.0])
        self.assertEqual(creds.token, "partial_clamped_at")

        # Now test real end-to-end AuthorizedSession 401 retry across 4 threads.
        token_post_calls = 0
        count_lock = threading.Lock()
        barrier = threading.Barrier(4)

        with requests_mock.Mocker() as m:

            def token_callback(request, context):
                nonlocal token_post_calls
                time.sleep(0.05)
                with count_lock:
                    token_post_calls += 1
                context.status_code = 200
                return {
                    "access_token": "e2e_fresh_at",
                    "refresh_token": "e2e_fresh_rt",
                    "expires_in": 3600,
                }

            def albums_callback(request, context):
                auth = request.headers.get("Authorization")
                if auth == "Bearer e2e_fresh_at":
                    context.status_code = 200
                    return {"albums": []}
                context.status_code = 401
                return {"error": "unauthorized"}

            m.post("https://oauth2.googleapis.com/token", json=token_callback)
            m.get(
                "https://photoslibrary.googleapis.com/v1/albums", json=albums_callback
            )

            def call_api(_):
                barrier.wait()
                resp = session.get("https://photoslibrary.googleapis.com/v1/albums")
                return resp.status_code

            with ThreadPoolExecutor(max_workers=4) as pool:
                statuses = list(pool.map(call_api, range(4)))

        self.assertEqual(statuses, [200, 200, 200, 200])
        self.assertEqual(token_post_calls, 1)

    def test_invalid_grant_after_concurrent_rotation_adopts_fresh_credentials(self):
        coordinator = TokenRefreshCoordinator(
            config_repo=self.config,
            lock_store=self.lock_store,
            proactive_jitter_seconds=0.0,
        )
        creds = CoordinatedCredentials(self.account.id, self.account, coordinator)

        def concurrent_rotation_then_invalid_grant(*args, **kwargs):
            # Another node rotates/reauthorizes v0 -> v1 while our stale rt fails.
            self.config.update_gphotos_config(
                UpdateGPhotosConfigRequest(
                    id=self.account.id,
                    new_read_write_credentials=Credentials(
                        token="rotated_fresh_at",
                        refresh_token="rotated_fresh_rt",
                        token_uri="https://oauth2.googleapis.com/token",
                        client_id="cid",
                        client_secret="csec",
                        expiry=datetime.now(timezone.utc).replace(tzinfo=None)
                        + timedelta(hours=1),
                    ),
                )
            )
            raise RefreshError(
                "invalid_grant: Token has been expired or revoked.",
                {"error": "invalid_grant"},
            )

        creds.refresh(concurrent_rotation_then_invalid_grant)
        self.assertEqual(creds.token, "rotated_fresh_at")
        self.assertEqual(creds.token_version, 1)
        saved = self.config.get_gphotos_config_by_id(self.account.id)
        self.assertEqual(saved.auth_status, "ACTIVE")

    def test_expired_db_version_is_refreshed_in_one_shot_and_release_error_is_safe(
        self,
    ):
        # Put an already-expired v1 in DB while local credentials are at v0.
        prior_lease = self.lock_store.try_acquire(
            f"token_refresh:{self.account.id}", owner="prior-node", ttl_seconds=30
        )
        assert prior_lease is not None
        self.lock_store.release(
            f"token_refresh:{self.account.id}",
            owner="prior-node",
            fencing_token=prior_lease.fencing_token,
        )
        self.config.commit_refreshed_credentials(
            CommitRefreshedCredentialsRequest(
                id=self.account.id,
                expected_token_version=0,
                fencing_token=prior_lease.fencing_token,
                new_credentials=Credentials(
                    token="expired_v1",
                    refresh_token="rt_v1",
                    token_uri="https://oauth2.googleapis.com/token",
                    client_id="cid",
                    client_secret="csec",
                    expiry=datetime(2020, 1, 1),
                ),
            )
        )
        mock_store = MagicMock(wraps=self.lock_store)
        mock_store.release.side_effect = RuntimeError("transient release error")

        coordinator = TokenRefreshCoordinator(
            config_repo=self.config,
            lock_store=mock_store,
            proactive_jitter_seconds=0.0,
        )
        creds = CoordinatedCredentials(self.account.id, self.account, coordinator)
        mock_req = Mock(return_value=_make_token_response("fresh_v2", expires_in=3600))
        creds.refresh(mock_req)

        self.assertEqual(mock_req.call_count, 1)
        self.assertEqual(creds.token, "fresh_v2")
        self.assertEqual(creds.token_version, 2)
