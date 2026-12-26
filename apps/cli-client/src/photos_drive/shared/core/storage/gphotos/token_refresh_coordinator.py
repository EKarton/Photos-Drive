from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import functools
import logging
import os
import random
import socket
import threading
import time
from typing import Any, Callable, Optional
import uuid

from bson.objectid import ObjectId
from google.auth.exceptions import RefreshError
from google.auth.transport.requests import Request as GoogleAuthRequest
from google.oauth2.credentials import Credentials

from photos_drive.shared.core.config.config import (
    CommitRefreshedCredentialsRequest,
    Config,
    GPhotosAuthStatus,
    GPhotosConfig,
    MarkGPhotosReauthRequiredRequest,
)
from photos_drive.shared.core.locks.distributed_lock import DistributedLockStore

logger = logging.getLogger(__name__)

DEFAULT_LOCK_TTL_SECONDS = 30
DEFAULT_LOCK_HEADROOM_SECONDS = 15.0
DEFAULT_HTTP_TIMEOUT_SECONDS = 10.0
DEFAULT_MAX_WAIT_SECONDS = 35.0
DEFAULT_INITIAL_POLL_SECONDS = 0.1
DEFAULT_MAX_POLL_SECONDS = 0.5
DEFAULT_PROACTIVE_MARGIN_SECONDS = 300.0
DEFAULT_PROACTIVE_JITTER_SECONDS = 60.0
DEFAULT_REAUTH_RECHECK_COOLDOWN_SECONDS = 5.0


class ReauthRequiredError(RuntimeError):
    """Raised when a Google Photos account's refresh token has been revoked."""

    def __init__(self, account_id: ObjectId, message: Optional[str] = None):
        self.account_id = account_id
        super().__init__(
            message
            or (
                f"Google Photos account {account_id} requires re-authorization. "
                "Run 'photos_drive_cli config reauthorize gphotos'."
            )
        )


class TokenRefreshTimeoutError(RuntimeError):
    """Raised when waiting for a distributed token refresh lock times out."""

    def __init__(self, account_id: ObjectId, message: Optional[str] = None):
        self.account_id = account_id
        super().__init__(
            message
            or (
                f"Timed out waiting for token refresh lock for Google Photos "
                f"account {account_id}."
            )
        )


@dataclass(frozen=True)
class CredentialSnapshot:
    """Immutable point-in-time snapshot of a Google Photos account's credentials."""

    credentials: Credentials
    token_version: int
    auth_status: GPhotosAuthStatus


def _to_naive_utc(dt: Optional[datetime]) -> Optional[datetime]:
    """google-auth Credentials.expiry must be timezone-naive UTC."""
    if dt is None:
        return None
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def _clone_credentials(creds: Credentials) -> Credentials:
    return Credentials(
        token=creds.token,
        refresh_token=creds.refresh_token,
        token_uri=creds.token_uri,
        client_id=creds.client_id,
        client_secret=creds.client_secret,
        expiry=_to_naive_utc(creds.expiry),
    )


def _is_invalid_grant_error(exc: BaseException) -> bool:
    if isinstance(exc, RefreshError):
        for arg in exc.args:
            if isinstance(arg, dict) and arg.get("error") == "invalid_grant":
                return True
            if isinstance(arg, str) and "invalid_grant" in arg.lower():
                return True
    return "invalid_grant" in str(exc).lower()


class _TimeoutRequestWrapper:
    """Wraps a real google-auth Request to enforce an upper-bound HTTP timeout."""

    def __init__(
        self,
        inner: GoogleAuthRequest,
        timeout_seconds: float,
        base_args: tuple[Any, ...] = (),
        base_keywords: Optional[dict[str, Any]] = None,
    ):
        self._inner = inner
        self._timeout_seconds = timeout_seconds
        self._base_args = base_args
        self._base_keywords = dict(base_keywords) if base_keywords else {}

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        merged_kwargs = dict(self._base_keywords)
        merged_kwargs.update(kwargs)
        existing = merged_kwargs.get("timeout")
        if isinstance(existing, (int, float)):
            merged_kwargs["timeout"] = min(float(existing), self._timeout_seconds)
        else:
            merged_kwargs["timeout"] = self._timeout_seconds
        return self._inner(*self._base_args, *args, **merged_kwargs)


def _wrap_request_with_timeout(request: Any, timeout_seconds: float) -> Any:
    if isinstance(request, GoogleAuthRequest):
        return _TimeoutRequestWrapper(request, timeout_seconds)
    if isinstance(request, functools.partial) and isinstance(
        request.func, GoogleAuthRequest
    ):
        return _TimeoutRequestWrapper(
            request.func,
            timeout_seconds,
            base_args=request.args,
            base_keywords=request.keywords,
        )
    return request


class _AccountState:
    def __init__(self, config: GPhotosConfig, proactive_jitter_seconds: float):
        self.lock = threading.RLock()
        self.credentials = _clone_credentials(config.read_write_credentials)
        self.token_version = config.token_version
        self.auth_status: GPhotosAuthStatus = config.auth_status
        self.last_reauth_check_monotonic: Optional[float] = None
        self.proactive_jitter_seconds = proactive_jitter_seconds

    def snapshot(self) -> CredentialSnapshot:
        return CredentialSnapshot(
            credentials=_clone_credentials(self.credentials),
            token_version=self.token_version,
            auth_status=self.auth_status,
        )

    def adopt_config(
        self, config: GPhotosConfig, checked_at_monotonic: Optional[float] = None
    ) -> CredentialSnapshot:
        self.credentials = _clone_credentials(config.read_write_credentials)
        self.token_version = config.token_version
        self.auth_status = config.auth_status
        if config.auth_status == "REAUTH_REQUIRED":
            self.last_reauth_check_monotonic = checked_at_monotonic
        else:
            self.last_reauth_check_monotonic = None
        return self.snapshot()


class TokenRefreshCoordinator:
    """
    Two-layer DB-agnostic OAuth2 token refresh coordinator for the Python CLI.

    - Layer 1: Per-account threading.RLock singleflight + failed_version guard so
      concurrent upload/clean threads collapse into a single refresh.
    - Layer 2: DistributedLockStore lease (token_refresh:<account_id>) with
      monotonic fencing tokens and versioned pull so CLI processes, Web API
      cluster workers, and horizontally scaled replicas never concurrently call
      Google's OAuth2 token endpoint for the same account.
    """

    def __init__(
        self,
        config_repo: Config,
        lock_store: DistributedLockStore,
        owner: Optional[str] = None,
        lock_ttl_seconds: int = DEFAULT_LOCK_TTL_SECONDS,
        lock_headroom_seconds: float = DEFAULT_LOCK_HEADROOM_SECONDS,
        http_timeout_seconds: float = DEFAULT_HTTP_TIMEOUT_SECONDS,
        max_wait_seconds: float = DEFAULT_MAX_WAIT_SECONDS,
        initial_poll_seconds: float = DEFAULT_INITIAL_POLL_SECONDS,
        max_poll_seconds: float = DEFAULT_MAX_POLL_SECONDS,
        proactive_margin_seconds: float = DEFAULT_PROACTIVE_MARGIN_SECONDS,
        proactive_jitter_seconds: float = DEFAULT_PROACTIVE_JITTER_SECONDS,
        reauth_recheck_cooldown_seconds: float = (
            DEFAULT_REAUTH_RECHECK_COOLDOWN_SECONDS
        ),
        now_utc_fn: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
        monotonic_fn: Callable[[], float] = time.monotonic,
        sleep_fn: Callable[[float], None] = time.sleep,
        random_fn: Callable[[], float] = random.random,
    ):
        self._config_repo = config_repo
        self._lock_store = lock_store
        self._owner = (
            owner or f"cli:{socket.gethostname()}:{os.getpid()}:{uuid.uuid4()}"
        )
        self._lock_ttl_seconds = lock_ttl_seconds
        self._lock_headroom_seconds = lock_headroom_seconds
        self._http_timeout_seconds = http_timeout_seconds
        self._max_wait_seconds = max_wait_seconds
        self._initial_poll_seconds = initial_poll_seconds
        self._max_poll_seconds = max_poll_seconds
        self._proactive_margin_seconds = proactive_margin_seconds
        self._proactive_jitter_seconds = proactive_jitter_seconds
        self._reauth_recheck_cooldown_seconds = reauth_recheck_cooldown_seconds
        self._now_utc = now_utc_fn
        self._monotonic = monotonic_fn
        self._sleep = sleep_fn
        self._random = random_fn

        self._states_guard = threading.Lock()
        self._states: dict[ObjectId, _AccountState] = {}

    def register_account(self, config: GPhotosConfig) -> CredentialSnapshot:
        """Seeds the in-memory cache for an account from an initial GPhotosConfig."""
        with self._states_guard:
            existing = self._states.get(config.id)
            if existing is None:
                jitter = self._random() * self._proactive_jitter_seconds
                existing = _AccountState(config, proactive_jitter_seconds=jitter)
                self._states[config.id] = existing
            return existing.snapshot()

    def _get_or_load_state(self, account_id: ObjectId) -> _AccountState:
        with self._states_guard:
            state = self._states.get(account_id)
            if state is not None:
                return state
        loaded = self._config_repo.get_gphotos_config_by_id(account_id)
        with self._states_guard:
            state = self._states.get(account_id)
            if state is None:
                jitter = self._random() * self._proactive_jitter_seconds
                state = _AccountState(loaded, proactive_jitter_seconds=jitter)
                self._states[account_id] = state
            return state

    def _is_expired(self, creds: Credentials) -> bool:
        if not creds.token:
            return True
        expiry = _to_naive_utc(creds.expiry)
        if expiry is None:
            return False
        now_naive = _to_naive_utc(self._now_utc())
        assert now_naive is not None
        return now_naive >= expiry

    def _is_fresh_and_active(self, config: GPhotosConfig, failed_version: int) -> bool:
        if (
            config.auth_status == "REAUTH_REQUIRED"
            or config.token_version <= failed_version
        ):
            return False
        return not self._is_expired(config.read_write_credentials)

    def _is_proactively_expired(self, state: _AccountState) -> bool:
        if not state.credentials.token:
            return True
        expiry = _to_naive_utc(state.credentials.expiry)
        if expiry is None:
            return False
        now_naive = _to_naive_utc(self._now_utc())
        assert now_naive is not None
        margin = timedelta(
            seconds=self._proactive_margin_seconds + state.proactive_jitter_seconds
        )
        return now_naive + margin >= expiry

    def get_valid_credentials(
        self, account_id: ObjectId, request: Any
    ) -> CredentialSnapshot:
        """
        Returns a valid CredentialSnapshot, proactively refreshing via the
        distributed coordinator if missing or within the proactive expiry window.
        """
        state = self._get_or_load_state(account_id)
        with state.lock:
            if state.auth_status == "REAUTH_REQUIRED":
                self._check_reauth_recovery_locked(account_id, state)

            if not self._is_proactively_expired(state):
                return state.snapshot()

            failed_version = state.token_version
            return self._refresh_locked(
                account_id=account_id,
                state=state,
                failed_version=failed_version,
                request=request,
            )

    def refresh_credentials(
        self,
        account_id: ObjectId,
        failed_version: int,
        request: Any,
    ) -> CredentialSnapshot:
        """
        Coordinates an OAuth2 refresh for `account_id` after `failed_version`
        expired or returned HTTP 401.
        """
        state = self._get_or_load_state(account_id)
        with state.lock:
            # Layer 1 failed_version guard: if a sibling thread already advanced
            # token_version past the version that failed, adopt immediately.
            if (
                state.auth_status == "ACTIVE"
                and state.token_version > failed_version
                and not self._is_proactively_expired(state)
            ):
                return state.snapshot()

            if state.auth_status == "REAUTH_REQUIRED":
                recovered = self._check_reauth_recovery_locked(account_id, state)
                if recovered.token_version > failed_version and (
                    not self._is_proactively_expired(state)
                ):
                    return recovered

            return self._refresh_locked(
                account_id=account_id,
                state=state,
                failed_version=failed_version,
                request=request,
            )

    def _check_reauth_recovery_locked(
        self, account_id: ObjectId, state: _AccountState
    ) -> CredentialSnapshot:
        now_mono = self._monotonic()
        if (
            state.last_reauth_check_monotonic is not None
            and (now_mono - state.last_reauth_check_monotonic)
            < self._reauth_recheck_cooldown_seconds
        ):
            raise ReauthRequiredError(account_id)

        latest = self._config_repo.get_gphotos_config_by_id(account_id)
        snapshot = state.adopt_config(latest, checked_at_monotonic=now_mono)
        if latest.auth_status == "REAUTH_REQUIRED":
            raise ReauthRequiredError(account_id)
        return snapshot

    def _perform_upstream_refresh(
        self, source_creds: Credentials, request: Any
    ) -> Credentials:
        temp_creds = _clone_credentials(source_creds)
        effective_request = _wrap_request_with_timeout(
            request, self._http_timeout_seconds
        )
        temp_creds.refresh(effective_request)
        temp_creds.expiry = _to_naive_utc(temp_creds.expiry)
        if not temp_creds.refresh_token:
            temp_creds._refresh_token = source_creds.refresh_token
        return temp_creds

    def _refresh_locked(
        self,
        account_id: ObjectId,
        state: _AccountState,
        failed_version: int,
        request: Any,
    ) -> CredentialSnapshot:
        # Quick DB version check (Versioned Pull) before contending on lock.
        initial = self._config_repo.get_gphotos_config_by_id(account_id)
        if initial.auth_status == "REAUTH_REQUIRED":
            state.adopt_config(initial, checked_at_monotonic=self._monotonic())
            raise ReauthRequiredError(account_id)
        if self._is_fresh_and_active(initial, failed_version):
            logger.debug(
                "Adopted refreshed credentials for %s (v%d > v%d) before lock",
                account_id,
                initial.token_version,
                failed_version,
            )
            return state.adopt_config(initial)

        lock_key = f"token_refresh:{str(account_id)}"
        deadline = self._monotonic() + self._max_wait_seconds
        poll_delay = self._initial_poll_seconds

        while True:
            lease = self._lock_store.try_acquire(
                lock_key=lock_key,
                owner=self._owner,
                ttl_seconds=self._lock_ttl_seconds,
            )

            if lease is not None:
                try:
                    latest = self._config_repo.get_gphotos_config_by_id(account_id)
                    if latest.auth_status == "REAUTH_REQUIRED":
                        state.adopt_config(
                            latest, checked_at_monotonic=self._monotonic()
                        )
                        raise ReauthRequiredError(account_id)

                    if self._is_fresh_and_active(latest, failed_version):
                        logger.debug(
                            "Adopted refreshed credentials for %s (v%d > v%d) "
                            "inside lock",
                            account_id,
                            latest.token_version,
                            failed_version,
                        )
                        return state.adopt_config(latest)

                    remaining_ttl = self._lock_ttl_seconds - (
                        self._monotonic() - lease.acquired_at_monotonic
                    )
                    if remaining_ttl < self._lock_headroom_seconds:
                        logger.warning(
                            "Insufficient lease headroom (%.2fs < %.2fs) for %s; "
                            "re-acquiring lock",
                            remaining_ttl,
                            self._lock_headroom_seconds,
                            account_id,
                        )
                    else:
                        try:
                            refreshed = self._perform_upstream_refresh(
                                latest.read_write_credentials, request
                            )
                        except Exception as exc:
                            if _is_invalid_grant_error(exc):
                                # Conditionally mark REAUTH_REQUIRED only if no newer
                                # version was committed (rotation/reauth) mid-flight.
                                self._config_repo.mark_gphotos_reauth_required(
                                    MarkGPhotosReauthRequiredRequest(
                                        id=account_id,
                                        expected_token_version=latest.token_version,
                                    )
                                )
                                after = self._config_repo.get_gphotos_config_by_id(
                                    account_id
                                )
                                if self._is_fresh_and_active(
                                    after, latest.token_version
                                ):
                                    logger.info(
                                        "Adopted fresher credentials for %s (v%d) "
                                        "after stale invalid_grant",
                                        account_id,
                                        after.token_version,
                                    )
                                    return state.adopt_config(after)
                                logger.error(
                                    "OAuth invalid_grant for Google Photos account %s; "
                                    "marked REAUTH_REQUIRED",
                                    account_id,
                                )
                                state.adopt_config(
                                    after, checked_at_monotonic=self._monotonic()
                                )
                                raise ReauthRequiredError(account_id) from exc
                            raise

                        committed = self._config_repo.commit_refreshed_credentials(
                            CommitRefreshedCredentialsRequest(
                                id=account_id,
                                expected_token_version=latest.token_version,
                                fencing_token=lease.fencing_token,
                                new_credentials=refreshed,
                            )
                        )
                        if committed:
                            logger.debug(
                                "Committed refreshed credentials for %s "
                                "(v%d, fence=%d)",
                                account_id,
                                latest.token_version + 1,
                                lease.fencing_token,
                            )
                            state.credentials = _clone_credentials(refreshed)
                            state.token_version = latest.token_version + 1
                            state.auth_status = "ACTIVE"
                            state.last_reauth_check_monotonic = None
                            return state.snapshot()

                        # Zombie fencing rejection: another node won the lease
                        # and already committed a newer version.
                        winner = self._config_repo.get_gphotos_config_by_id(account_id)
                        if winner.auth_status == "REAUTH_REQUIRED":
                            state.adopt_config(
                                winner, checked_at_monotonic=self._monotonic()
                            )
                            raise ReauthRequiredError(account_id)
                        if self._is_fresh_and_active(winner, failed_version):
                            logger.info(
                                "Zombie refresh commit rejected for %s; adopted v%d",
                                account_id,
                                winner.token_version,
                            )
                            return state.adopt_config(winner)
                finally:
                    try:
                        self._lock_store.release(
                            lock_key=lock_key,
                            owner=self._owner,
                            fencing_token=lease.fencing_token,
                        )
                    except Exception as release_exc:
                        logger.warning(
                            "Failed to release token refresh lock for %s: %s",
                            account_id,
                            release_exc,
                        )
            else:
                latest = self._config_repo.get_gphotos_config_by_id(account_id)
                if latest.auth_status == "REAUTH_REQUIRED":
                    state.adopt_config(latest, checked_at_monotonic=self._monotonic())
                    raise ReauthRequiredError(account_id)
                if self._is_fresh_and_active(latest, failed_version):
                    logger.debug(
                        "Adopted refreshed credentials for %s (v%d > v%d) "
                        "while polling",
                        account_id,
                        latest.token_version,
                        failed_version,
                    )
                    return state.adopt_config(latest)

            remaining_wait = deadline - self._monotonic()
            if remaining_wait <= 0:
                final_check = self._config_repo.get_gphotos_config_by_id(account_id)
                if final_check.auth_status == "REAUTH_REQUIRED":
                    state.adopt_config(
                        final_check, checked_at_monotonic=self._monotonic()
                    )
                    raise ReauthRequiredError(account_id)
                if self._is_fresh_and_active(final_check, failed_version):
                    return state.adopt_config(final_check)
                raise TokenRefreshTimeoutError(account_id)

            jittered_delay = poll_delay * (0.5 + self._random())
            self._sleep(min(jittered_delay, remaining_wait))
            poll_delay = min(poll_delay * 2.0, self._max_poll_seconds)


class CoordinatedCredentials(Credentials):
    """
    google-auth Credentials subclass backed by TokenRefreshCoordinator.

    Ensures all threads sharing an AuthorizedSession and all processes sharing a
    Config/DistributedLockStore coordinate OAuth2 refreshes safely with zero
    concurrent upstream POST /token collisions.
    """

    def __init__(
        self,
        account_id: ObjectId,
        initial_config: GPhotosConfig,
        coordinator: TokenRefreshCoordinator,
    ):
        creds = initial_config.read_write_credentials
        super().__init__(
            token=creds.token,
            refresh_token=creds.refresh_token,
            token_uri=creds.token_uri,
            client_id=creds.client_id,
            client_secret=creds.client_secret,
            expiry=_to_naive_utc(creds.expiry),
        )
        self._account_id = account_id
        self._coordinator = coordinator
        self._state_lock = threading.RLock()
        self._thread_local = threading.local()
        snapshot = self._coordinator.register_account(initial_config)
        self._token_version = snapshot.token_version

    @property
    def token_version(self) -> int:
        with self._state_lock:
            return self._token_version

    def _sync_from_snapshot(self, snapshot: CredentialSnapshot) -> None:
        with self._state_lock:
            if snapshot.token_version < self._token_version:
                return
            self.token = snapshot.credentials.token
            self._refresh_token = snapshot.credentials.refresh_token
            self._token_uri = snapshot.credentials.token_uri
            self._client_id = snapshot.credentials.client_id
            self._client_secret = snapshot.credentials.client_secret
            self.expiry = _to_naive_utc(snapshot.credentials.expiry)
            self._token_version = snapshot.token_version

    def before_request(self, request: Any, method: str, url: str, headers: Any) -> None:
        snapshot = self._coordinator.get_valid_credentials(
            account_id=self._account_id,
            request=request,
        )
        self._sync_from_snapshot(snapshot)
        self._thread_local.last_applied_version = snapshot.token_version
        super().apply(headers, token=snapshot.credentials.token)

    def apply(self, headers: Any, token: Optional[str] = None) -> None:
        with self._state_lock:
            effective_token = token if token is not None else self.token
            self._thread_local.last_applied_version = self._token_version
        super().apply(headers, token=effective_token)

    def refresh(self, request: Any) -> None:
        failed_version = getattr(self._thread_local, "last_applied_version", None)
        if failed_version is None:
            failed_version = self.token_version

        snapshot = self._coordinator.refresh_credentials(
            account_id=self._account_id,
            failed_version=failed_version,
            request=request,
        )
        self._sync_from_snapshot(snapshot)
        self._thread_local.last_applied_version = snapshot.token_version
