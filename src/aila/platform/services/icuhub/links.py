"""Personal account-link state machine, resync, and revocation."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode, urlsplit

from cryptography.exceptions import InvalidTag
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import select

from aila.config import get_settings
from aila.storage.database import async_session_scope
from aila.storage.db_models import (
    IcuHubAccountLinkRecord,
    IcuHubConnectionMetadataRecord,
    SecretRecord,
    UserRecord,
)
from aila.storage.registry import ConfigRegistry
from aila.storage.secrets import MasterKeyProvider, MasterKeySecretProtector

from .client import IcuHubClient
from .config import IcuHubDeploymentSettings, load_deployment_settings
from .context import IcuHubExecutionPrincipal, activate_icuhub_owner
from .errors import (
    IcuHubConfigurationError,
    IcuHubError,
    IcuHubGrantInactiveError,
    IcuHubGrantNotFoundError,
    IcuHubInvalidationError,
    IcuHubRequestError,
)
from .models import (
    IcuHubAuthorizationMode,
    IcuHubConnectionMetadata,
    IcuHubLinkCompletion,
)
from .tokens import icuhub_invalidations

__all__ = [
    "ICUHUB_TRANSACTION_COOKIE",
    "IcuHubLinkService",
    "IcuHubLinkSnapshot",
    "IcuHubLinkStart",
    "mark_exact_grant_inactive",
]

_log = logging.getLogger(__name__)

ICUHUB_TRANSACTION_COOKIE = "aila_icuhub_link"
_TRANSACTION_TTL = timedelta(minutes=10)
_MAX_COOKIE_CHARS = 8192


@dataclass(frozen=True, slots=True)
class IcuHubLinkStart:
    authorization_url: str
    expires_at: datetime
    cookie_name: str
    cookie_value: str = field(repr=False)
    cookie_path: str


@dataclass(frozen=True, slots=True)
class IcuHubLinkSnapshot:
    configured: bool
    link: IcuHubAccountLinkRecord | None
    connections: list[IcuHubConnectionMetadataRecord]


async def _execute_personal_query(session: AsyncSession, statement: Any) -> Any:
    """Execute an owner/id-pinned grant query without resource-team filtering."""
    missing = object()
    previous = session.info.pop("team_context", missing)
    try:
        return await session.execute(statement)
    finally:
        if previous is not missing:
            session.info["team_context"] = previous


async def _delete_connection_metadata(
    session: AsyncSession, link: IcuHubAccountLinkRecord
) -> None:
    result = await session.execute(
        select(IcuHubConnectionMetadataRecord).where(
            IcuHubConnectionMetadataRecord.account_link_id == link.id,
            IcuHubConnectionMetadataRecord.user_id == link.user_id,
        )
    )
    for row in result.scalars().all():
        await session.delete(row)


def _inactive_reason(reason: str) -> str:
    if (
        0 < len(reason) <= 64
        and reason.isascii()
        and all(character.isalnum() or character == "_" for character in reason)
    ):
        return reason
    return "grant_inactive"


async def _commit_grant_inactive(
    session: AsyncSession,
    link: IcuHubAccountLinkRecord,
    *,
    reason: str,
) -> IcuHubExecutionPrincipal:
    """Commit an exact row transition; cleanup remains a separate outcome."""

    principal = IcuHubExecutionPrincipal(
        user_id=link.user_id,
        team_id=link.team_id,
        grant_id=link.grant_id,
        icuhub_subject=link.icuhub_subject,
    )
    if link.status != "revoked":
        link.status = "reauthorization_required"
        link.status_reason = _inactive_reason(reason)
        link.revoked_at = None
        link.updated_at = datetime.now(UTC)
    await _delete_connection_metadata(session, link)
    await session.commit()
    return principal


async def mark_exact_grant_inactive(
    principal: IcuHubExecutionPrincipal, *, reason: str
) -> None:
    """Mark only the rejected grant, never a user's newer replacement.

    An absent or superseded row is left untouched, but the supplied old
    principal is still invalidated. Existing revoked/inactive rows also run
    cleanup so a failed earlier notification is retryable.
    """

    async with async_session_scope() as session:
        await activate_icuhub_owner(session, principal.user_id)
        stmt = (
            select(IcuHubAccountLinkRecord)
            .where(
                IcuHubAccountLinkRecord.user_id == principal.user_id,
                IcuHubAccountLinkRecord.grant_id == principal.grant_id,
            )
            .with_for_update()
        )
        result = await _execute_personal_query(session, stmt)
        link = result.scalars().first()
        if link is not None:
            await _commit_grant_inactive(session, link, reason=reason)
    await icuhub_invalidations.invalidate(principal)


class IcuHubLinkService:
    def __init__(
        self,
        *,
        client: IcuHubClient | None = None,
        config_registry: ConfigRegistry | None = None,
    ) -> None:
        self.client = client or IcuHubClient(config_registry=config_registry)
        self._registry = config_registry

    async def settings(self, *, require_configured: bool = True) -> IcuHubDeploymentSettings:
        return await load_deployment_settings(
            self._registry, require_configured=require_configured
        )

    @staticmethod
    def _protector() -> MasterKeySecretProtector:
        settings = get_settings()
        return MasterKeySecretProtector(
            MasterKeyProvider(settings.secret_keyring_path, settings.secret_active_key_version)
        )

    @staticmethod
    def _principal(link: IcuHubAccountLinkRecord) -> IcuHubExecutionPrincipal:
        return IcuHubExecutionPrincipal(
            user_id=link.user_id,
            team_id=link.team_id,
            grant_id=link.grant_id,
            icuhub_subject=link.icuhub_subject,
        )

    async def _link(
        self, session: AsyncSession, user: UserRecord, *, for_update: bool = False
    ) -> IcuHubAccountLinkRecord | None:
        await activate_icuhub_owner(session, user.id)
        stmt = select(IcuHubAccountLinkRecord).where(
            IcuHubAccountLinkRecord.user_id == user.id,
        )
        if for_update:
            stmt = stmt.with_for_update()
        result = await _execute_personal_query(session, stmt)
        return result.scalars().first()

    async def start_link(
        self,
        user: UserRecord,
        *,
        authorization_mode: IcuHubAuthorizationMode = "full",
    ) -> IcuHubLinkStart:
        settings = await self.settings()
        transaction_id = secrets.token_urlsafe(24)
        state = secrets.token_urlsafe(32)
        nonce = secrets.token_urlsafe(32)
        verifier = secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(
            hashlib.sha256(verifier.encode()).digest()
        ).rstrip(b"=").decode("ascii")
        authorization = await self.client.start_authorization(
            authorization_mode=authorization_mode,
            state=state,
            nonce=nonce,
            code_challenge=challenge,
        )
        now = datetime.now(UTC)
        inner = json.dumps(
            {
                "state": state,
                "nonce": nonce,
                "code_verifier": verifier,
                "authorization_mode": authorization_mode,
                "issued_at": now.timestamp(),
                "expires_at": (now + _TRANSACTION_TTL).timestamp(),
            },
            separators=(",", ":"),
        )
        secret_key = f"{user.id}:{transaction_id}"
        ciphertext, cookie_nonce, key_version, algorithm = self._protector().encrypt(
            scope="icuhub-link", secret_key=secret_key, plaintext=inner
        )
        outer = {
            "version": 1,
            "transaction_id": transaction_id,
            "user_id": user.id,
            "ciphertext": ciphertext,
            "nonce": cookie_nonce,
            "key_version": key_version,
            "algorithm": algorithm,
        }
        encoded = base64.urlsafe_b64encode(
            json.dumps(outer, separators=(",", ":")).encode()
        ).decode("ascii")
        if len(encoded) > _MAX_COOKIE_CHARS:
            raise IcuHubConfigurationError("ICUHUB link transaction is too large")
        return IcuHubLinkStart(
            authorization_url=authorization.authorization_url,
            expires_at=authorization.expires_at,
            cookie_name=ICUHUB_TRANSACTION_COOKIE,
            cookie_value=encoded,
            cookie_path=urlsplit(settings.callback_url).path or "/",
        )

    def _decrypt_transaction(
        self, cookie_value: str, user: UserRecord
    ) -> dict[str, Any]:
        if not cookie_value or len(cookie_value) > _MAX_COOKIE_CHARS:
            raise IcuHubRequestError("invalid_link_transaction", status_code=400)
        try:
            outer = json.loads(base64.urlsafe_b64decode(cookie_value.encode()))
            if not isinstance(outer, dict) or outer.get("version") != 1:
                raise ValueError("invalid transaction")
            transaction_id = outer["transaction_id"]
            if outer["user_id"] != user.id or not isinstance(transaction_id, str):
                raise ValueError("wrong user")
            synthetic = SecretRecord(
                id="ephemeral-icuhub-link",
                scope="icuhub-link",
                secret_key=f"{user.id}:{transaction_id}",
                backend="master-key",
                key_version=outer["key_version"],
                algorithm=outer["algorithm"],
                nonce=outer["nonce"],
                ciphertext=outer["ciphertext"],
            )
            inner = json.loads(self._protector().decrypt(synthetic))
            if not isinstance(inner, dict):
                raise ValueError("invalid transaction")
        except (InvalidTag, KeyError, TypeError, ValueError, RuntimeError) as exc:
            raise IcuHubRequestError("invalid_link_transaction", status_code=400) from exc
        now = datetime.now(UTC).timestamp()
        issued_at = inner.get("issued_at")
        expires_at = inner.get("expires_at")
        if (
            not isinstance(issued_at, (int, float))
            or not isinstance(expires_at, (int, float))
            or now >= expires_at
            or expires_at - issued_at > _TRANSACTION_TTL.total_seconds() + 1
            or now < issued_at - 30
        ):
            raise IcuHubRequestError("link_transaction_expired", status_code=400)
        if any(
            not isinstance(inner.get(name), str) or not inner[name]
            for name in ("state", "nonce", "code_verifier")
        ):
            raise IcuHubRequestError("invalid_link_transaction", status_code=400)
        if inner.get("authorization_mode") not in {"bootstrap", "full"}:
            raise IcuHubRequestError("invalid_link_transaction", status_code=400)
        return inner

    def validate_link_state(
        self, user: UserRecord, *, state: str, cookie_value: str
    ) -> dict[str, Any]:
        transaction = self._decrypt_transaction(cookie_value, user)
        if not hmac.compare_digest(state, transaction["state"]):
            raise IcuHubRequestError("invalid_link_state", status_code=400)
        return transaction

    async def complete_link(
        self,
        user: UserRecord,
        *,
        state: str,
        code: str,
        cookie_value: str,
    ) -> IcuHubAccountLinkRecord:
        transaction = self.validate_link_state(user, state=state, cookie_value=cookie_value)
        if not code or len(code) > 2048:
            raise IcuHubRequestError("invalid_authorization_code", status_code=400)
        completion = await self.client.exchange_authorization_code(
            authorization_mode=transaction["authorization_mode"],
            code=code,
            code_verifier=transaction["code_verifier"],
        )
        try:
            return await self._store_completion(
                user,
                completion,
                authorization_mode=transaction["authorization_mode"],
            )
        except (SQLAlchemyError, OSError, IcuHubRequestError) as exc:
            if isinstance(exc, IcuHubRequestError) and exc.code != "grant_identity_changed":
                raise
            # A newly created upstream grant must not be orphaned when the local
            # commit or exact-subject check fails. Grant reuse is excluded above:
            # revoking that id would revoke the existing grant instead.
            try:
                await self.client.revoke_grant(completion.grant_id)
            except (RuntimeError, OSError):
                pass
            raise

    async def _store_completion(
        self,
        user: UserRecord,
        completion: IcuHubLinkCompletion,
        *,
        authorization_mode: IcuHubAuthorizationMode,
    ) -> IcuHubAccountLinkRecord:
        async with async_session_scope() as session:
            existing = await self._link(session, user, for_update=True)
            old_principal = self._principal(existing) if existing is not None else None
            if existing is not None and existing.grant_id == completion.grant_id:
                raise IcuHubRequestError("grant_reuse", status_code=409)
            if (
                authorization_mode == "full"
                and existing is not None
                and existing.icuhub_subject != completion.icuhub_subject
            ):
                raise IcuHubRequestError("grant_identity_changed", status_code=409)
            now = datetime.now(UTC)
            if existing is None:
                existing = IcuHubAccountLinkRecord(
                    user_id=user.id,
                    team_id=getattr(user, "team_id", None),
                    grant_id=completion.grant_id,
                    icuhub_subject=completion.icuhub_subject,
                    account_label=completion.account_label,
                    scopes_json=json.dumps(completion.scopes),
                    status="active",
                    grant_generation=1,
                    linked_at=now,
                    last_verified_at=now,
                    created_at=now,
                    updated_at=now,
                )
            else:
                existing.grant_id = completion.grant_id
                existing.icuhub_subject = completion.icuhub_subject
                existing.account_label = completion.account_label
                existing.scopes_json = json.dumps(completion.scopes)
                existing.status = "active"
                existing.grant_generation += 1
                existing.linked_at = now
                existing.last_verified_at = now
                existing.revoked_at = None
                existing.status_reason = None
                existing.updated_at = now
            session.add(existing)
            await session.flush()
            if old_principal is not None:
                result = await session.execute(
                    select(IcuHubConnectionMetadataRecord).where(
                        IcuHubConnectionMetadataRecord.account_link_id == existing.id,
                        IcuHubConnectionMetadataRecord.user_id == user.id,
                    )
                )
                for row in result.scalars().all():
                    await session.delete(row)
            await session.commit()
            link = existing
        if old_principal is not None:
            try:
                await icuhub_invalidations.invalidate(old_principal)
            except IcuHubInvalidationError as exc:
                # The new link committed successfully. Cleanup is independently
                # retryable and must not turn the callback into link_failed.
                _log.warning(
                    "ICUHUB relink committed but old-principal cleanup failed: %s",
                    type(exc).__name__,
                )
        return link

    async def status(self, user: UserRecord) -> IcuHubLinkSnapshot:
        settings = await self.settings(require_configured=False)
        async with async_session_scope() as session:
            link = await self._link(session, user)
            connections: list[IcuHubConnectionMetadataRecord] = []
            if link is not None:
                result = await session.execute(
                    select(IcuHubConnectionMetadataRecord)
                    .where(
                        IcuHubConnectionMetadataRecord.account_link_id == link.id,
                        IcuHubConnectionMetadataRecord.user_id == user.id,
                    )
                    .order_by(IcuHubConnectionMetadataRecord.slug)
                )
                connections = list(result.scalars().all())
        return IcuHubLinkSnapshot(
            configured=settings.configured, link=link, connections=connections
        )

    async def resync(self, user: UserRecord) -> IcuHubLinkSnapshot:
        settings = await self.settings()
        async with async_session_scope() as session:
            link = await self._link(session, user, for_update=True)
            if link is None:
                raise IcuHubGrantNotFoundError("No personal ICUHUB link exists")
            if link.status != "active":
                result = await session.execute(
                    select(IcuHubConnectionMetadataRecord)
                    .where(
                        IcuHubConnectionMetadataRecord.account_link_id == link.id,
                        IcuHubConnectionMetadataRecord.user_id == user.id,
                    )
                    .order_by(IcuHubConnectionMetadataRecord.slug)
                )
                return IcuHubLinkSnapshot(
                    configured=True,
                    link=link,
                    connections=list(result.scalars().all()),
                )
            principal = self._principal(link)
            try:
                remote = await self.client.get_grant(link.grant_id)
            except IcuHubGrantInactiveError as exc:
                committed_principal = await _commit_grant_inactive(
                    session, link, reason=str(exc)
                )
                try:
                    await icuhub_invalidations.invalidate(committed_principal)
                except IcuHubInvalidationError as cleanup_error:
                    raise exc from cleanup_error
                raise
            if (
                remote.grant_id != link.grant_id
                or remote.client_id != settings.client_id
                or remote.icuhub_subject != link.icuhub_subject
            ):
                error = IcuHubGrantInactiveError("ICUHUB grant identity changed")
                committed_principal = await _commit_grant_inactive(
                    session, link, reason="grant_identity_changed"
                )
                try:
                    await icuhub_invalidations.invalidate(committed_principal)
                except IcuHubInvalidationError as cleanup_error:
                    raise error from cleanup_error
                raise error
            if remote.status != "active":
                link.status = (
                    "revoked" if remote.status == "revoked" else "reauthorization_required"
                )
                link.status_reason = remote.status
                link.revoked_at = datetime.now(UTC) if remote.status == "revoked" else None
                link.updated_at = datetime.now(UTC)
                await _delete_connection_metadata(session, link)
                await session.commit()
                await icuhub_invalidations.invalidate(principal)
                return IcuHubLinkSnapshot(configured=True, link=link, connections=[])
            connections = list(remote.connections)
            if any(
                item.owner_user_id is not None
                and item.owner_user_id != link.icuhub_subject
                for item in connections
            ):
                raise IcuHubGrantInactiveError("ICUHUB returned a foreign connection")
            await self._replace_connections(session, link, connections)
            now = datetime.now(UTC)
            link.account_label = remote.account_label or link.account_label
            link.scopes_json = json.dumps(remote.scopes)
            link.last_verified_at = now
            link.status_reason = None
            link.updated_at = now
            await session.flush()
            result = await session.execute(
                select(IcuHubConnectionMetadataRecord)
                .where(IcuHubConnectionMetadataRecord.account_link_id == link.id)
                .order_by(IcuHubConnectionMetadataRecord.slug)
            )
            rows = list(result.scalars().all())
            await session.commit()
        return IcuHubLinkSnapshot(configured=True, link=link, connections=rows)

    @staticmethod
    async def _replace_connections(
        session: AsyncSession,
        link: IcuHubAccountLinkRecord,
        connections: list[IcuHubConnectionMetadata],
    ) -> None:
        result = await session.execute(
            select(IcuHubConnectionMetadataRecord).where(
                IcuHubConnectionMetadataRecord.account_link_id == link.id,
                IcuHubConnectionMetadataRecord.user_id == link.user_id,
            )
        )
        existing = {row.connection_id: row for row in result.scalars().all()}
        seen: set[str] = set()
        now = datetime.now(UTC)
        for item in connections:
            if item.connection_id in seen:
                raise IcuHubRequestError("duplicate_connection", status_code=502)
            seen.add(item.connection_id)
            row = existing.get(item.connection_id)
            if row is None:
                row = IcuHubConnectionMetadataRecord(
                    account_link_id=link.id,
                    user_id=link.user_id,
                    connection_id=item.connection_id,
                    kind=item.kind,
                    slug=item.slug,
                    display_name=item.display_name,
                    status=item.status,
                    created_at=now,
                    updated_at=now,
                )
            row.kind = item.kind
            row.slug = item.slug
            row.display_name = item.display_name
            row.status = item.status
            row.allowed_operations_json = (
                json.dumps(item.allowed_operations)
                if item.allowed_operations is not None
                else None
            )
            row.manifest_version = item.manifest_version
            row.health_status = item.health_status
            row.last_health_at = item.last_health_at
            row.last_synced_at = now
            row.updated_at = now
            session.add(row)
        for connection_id, row in existing.items():
            if connection_id not in seen:
                await session.delete(row)
        await session.flush()

    async def revoke(self, user: UserRecord) -> None:
        async with async_session_scope() as session:
            link = await self._link(session, user, for_update=True)
            if link is None:
                return
            principal = self._principal(link)
            if link.status != "revoked":
                try:
                    await self.client.revoke_grant(link.grant_id)
                except IcuHubGrantInactiveError:
                    # Upstream inactivity already satisfies the revocation's
                    # security outcome; persist the local terminal state.
                    pass
                except (IcuHubError, InvalidTag, OSError, ValueError):
                    link.status = "reauthorization_required"
                    link.status_reason = "revocation_unconfirmed"
                    link.updated_at = datetime.now(UTC)
                    await session.commit()
                    await icuhub_invalidations.invalidate(principal)
                    raise
                now = datetime.now(UTC)
                link.status = "revoked"
                link.status_reason = None
                link.revoked_at = now
                link.updated_at = now
                await _delete_connection_metadata(session, link)
                await session.commit()
        # This deliberately runs for already-revoked rows too. A prior attempt
        # may have committed the row and then failed local or peer cleanup.
        await icuhub_invalidations.invalidate(principal)

    async def mark_grant_inactive(
        self, user: UserRecord, *, grant_id: str, reason: str
    ) -> None:
        """Fail closed after ICUHUB reports grant/token revocation or disablement."""

        async with async_session_scope() as session:
            link = await self._link(session, user)
            if link is None or link.grant_id != grant_id:
                # A response for an old grant must never deactivate a newer link.
                return
            principal = self._principal(link)
        await mark_exact_grant_inactive(principal, reason=reason)

    @staticmethod
    def return_url(settings: IcuHubDeploymentSettings, outcome: str) -> str:
        marker = "linked" if outcome == "linked" else "link_failed"
        return settings.link_return_url + "?" + urlencode(
            {"settings": "icuhub", "icuhub": marker}
        )
