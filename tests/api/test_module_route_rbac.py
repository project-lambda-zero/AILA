"""Route policy inventory and pre-side-effect RBAC checks for VR, malware, and forensics."""
from __future__ import annotations

import inspect
import shutil
import tempfile
from collections.abc import Iterator
from pathlib import Path
from typing import cast

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

import aila.api.deps as api_deps
import aila.modules.forensics.api_router as forensics_api
import aila.modules.malware.api_router as malware_api
import aila.modules.vr.api_router as vr_api
from aila.api.auth import AuthContext, require_user_or_api_key
from aila.api.limiter import limiter
from aila.modules.forensics.api_router import limiter as forensics_limiter
from aila.platform.contracts.auth import require_auth


def _routes(value: str) -> frozenset[tuple[str, str]]:
    return frozenset(
        (method, path)
        for line in value.strip().splitlines()
        if line.strip()
        for method, path in [line.strip().split(" ", 1)]
    )


# Complete mutation/dispatch inventory from AILA-RBAC-001. Every other GET is an
# intentional authenticated read; the two reader POST exceptions are listed below.
_OPERATOR_ROUTES = {
    "vr": _routes("""
POST /projects
POST /projects/upload
DELETE /projects/{project_id}
PATCH /findings/{finding_id}
PATCH /projects/{project_id}/findings/{finding_id}/disclosure
POST /workspaces
PATCH /workspaces/{workspace_id}
DELETE /workspaces/{workspace_id}
POST /targets
PATCH /targets/{target_id}
DELETE /targets/{target_id}
POST /targets/{target_id}/rank
POST /targets/{target_id}/analyze
POST /targets/{target_id}/resume-analysis
POST /targets/{target_id}/refresh-source
POST /targets/{target_id}/upload
POST /targets/upload-apk
POST /targets/{target_id}/masvs-audit
POST /targets/{target_id}/apk-static-audit
POST /targets/{target_id}/masvs-report
POST /targets/{target_id}/sast-audit
POST /investigations
PATCH /investigations/{investigation_id}/favorite
POST /investigations/{investigation_id}/verify
POST /investigations/{investigation_id}/narrative
POST /investigations/{investigation_id}/outcomes/{outcome_id}/promote-to-finding
DELETE /investigations/{investigation_id}
POST /investigations/{investigation_id}/pause
POST /investigations/{investigation_id}/cancel
POST /investigations/{investigation_id}/resume
POST /investigations/{investigation_id}/reopen
POST /investigations/{investigation_id}/reset
POST /investigations/{investigation_id}/re-enqueue
POST /investigations/{investigation_id}/messages
POST /investigations/{investigation_id}/report.pdf
POST /findings/{finding_id}/draft-poc
POST /investigations/{investigation_id}/ledger/requests/{request_id}/decision
POST /investigations/{investigation_id}/outcomes/{outcome_id}/reviews
POST /investigations/{investigation_id}/branches/{branch_id}/fork
POST /investigations/{investigation_id}/branches/{branch_id}/merge
POST /investigations/{investigation_id}/branches/{branch_id}/promote
POST /investigations/{investigation_id}/branches/{branch_id}/abandon
POST /investigations/{investigation_id}/branches/{branch_id}/pause
POST /investigations/{investigation_id}/branches/{branch_id}/resume
POST /patterns
PATCH /patterns/{pattern_id}
DELETE /patterns/{pattern_id}
POST /disclosures
PATCH /disclosures/{submission_id}
DELETE /disclosures/{submission_id}
POST /disclosures/{submission_id}/render
PATCH /disclosures/{submission_id}/sections
POST /disclosures/{submission_id}/regenerate
POST /fuzz/campaigns
PATCH /fuzz/campaigns/{campaign_id}
POST /fuzz/campaigns/{campaign_id}/launch
POST /fuzz/campaigns/{campaign_id}/stop
DELETE /fuzz/campaigns/{campaign_id}
POST /fuzz/proposals/{proposal_id}/accept
POST /fuzz/proposals/{proposal_id}/reject
POST /fuzz/crashes
POST /fuzz/crashes/{crash_id}/triage
POST /fuzz/campaigns/{campaign_id}/telemetry
POST /investigations/{investigation_id}/targets
DELETE /investigations/{investigation_id}/targets/{target_id}
POST /investigations/{investigation_id}/strategy-branches
POST /cves
"""),
    "malware": _routes("""
POST /workspaces
PATCH /workspaces/{workspace_id}
DELETE /workspaces/{workspace_id}
POST /targets
POST /targets/upload
PATCH /targets/{target_id}
DELETE /targets/{target_id}
POST /targets/{target_id}/resume-analysis
POST /targets/{target_id}/retrigger-analysis
POST /projects
DELETE /projects/{project_id}
POST /investigations
PATCH /investigations/{investigation_id}
DELETE /investigations/{investigation_id}
POST /investigations/{investigation_id}/pause
POST /investigations/{investigation_id}/resume
POST /investigations/{investigation_id}/finalize
POST /investigations/{investigation_id}/reset
POST /investigations/{investigation_id}/re-enqueue
POST /investigations/{investigation_id}/targets
DELETE /investigations/{investigation_id}/targets/{target_id}
POST /investigations/{investigation_id}/branches/spawn
POST /branches/{branch_id}/abandon
POST /branches/{branch_id}/promote
POST /investigations/{investigation_id}/messages
POST /messages/{message_id}/ack
PATCH /outcomes/{outcome_id}
POST /outcomes/{outcome_id}/reviews
POST /investigations/{investigation_id}/synthesize
POST /investigations/{investigation_id}/narrative
POST /findings
DELETE /findings/{finding_id}
POST /patterns
PATCH /patterns/{pattern_id}
DELETE /patterns/{pattern_id}
POST /observations
POST /families
PATCH /families/{family_id}
DELETE /families/{family_id}
POST /playbooks
PATCH /playbooks/{playbook_id}
PATCH /playbooks/{playbook_id}/families/{family_id}
DELETE /playbooks/{playbook_id}
POST /playbooks/{playbook_id}/run
"""),
    "forensics": _routes("""
POST /projects
POST /projects/{project_id}/full-analysis
DELETE /projects/{project_id}
POST /projects/{project_id}/readiness-check
POST /projects/{project_id}/investigate
POST /projects/{project_id}/investigations/{investigation_id}/rerun
POST /projects/{project_id}/investigations/{investigation_id}/reap
DELETE /projects/{project_id}/writeups/{writeup_id}
POST /projects/{project_id}/directives
DELETE /projects/{project_id}/directives/{directive_id}
POST /projects/{project_id}/investigations/{investigation_id}/cancel
POST /projects/{project_id}/investigations/{investigation_id}/tag
DELETE /projects/{project_id}/solid-evidence/{evidence_id}
POST /projects/{project_id}/findings/suppress
DELETE /projects/{project_id}/findings/suppressions/{suppression_id}
"""),
}

_READER_POST_ROUTES = {
    ("forensics", "POST", "/projects/{project_id}/retrieve-file"),
    ("forensics", "POST", "/projects/{project_id}/fetch-raw"),
}
_ROUTER_FACTORIES = {
    "vr": vr_api.create_vr_router,
    "malware": malware_api.create_malware_router,
    "forensics": forensics_api.create_forensics_router,
}
_DENIAL_CASES = [
    (module, method, path, auth_type)
    for module, routes in _OPERATOR_ROUTES.items()
    for method, path in sorted(routes)
    for auth_type in ("user", "api_key")
]


def _route_methods(router: APIRouter) -> frozenset[tuple[str, str]]:
    return frozenset(
        (method, route.path)
        for route in router.routes
        if isinstance(route, APIRoute)
        for method in route.methods
    )


@pytest.mark.parametrize("module", tuple(_ROUTER_FACTORIES))
def test_route_policy_inventory_is_complete(module: str) -> None:
    router = _ROUTER_FACTORIES[module]()
    actual = _route_methods(router)
    operator = _OPERATOR_ROUTES[module]
    assert operator <= actual
    assert len(operator) == {"vr": 67, "malware": 44, "forensics": 15}[module]

    # Every route is classified: GETs and the two request-body transport reads
    # stay reader-accessible, while every other method/path must be listed above.
    unclassified = {
        (method, path)
        for method, path in actual
        if method != "GET"
        and (method, path) not in operator
        and (module, method, path) not in _READER_POST_ROUTES
    }
    assert not unclassified

    for route in router.routes:
        if not isinstance(route, APIRoute):
            continue
        for method in route.methods:
            if method != "GET" and (module, method, route.path) not in _READER_POST_ROUTES:
                continue
            auth = inspect.signature(route.endpoint).parameters["auth"].default
            assert auth.dependency is require_auth, f"reader route lost require_auth: {method} {route.path}"


@pytest.fixture(scope="module")
def client() -> Iterator[TestClient]:
    old_shared = limiter.enabled
    old_forensics = forensics_limiter.enabled
    limiter.enabled = False
    forensics_limiter.enabled = False
    app = FastAPI()
    for module, factory in _ROUTER_FACTORIES.items():
        app.include_router(factory(), prefix=f"/{module}")
    with TestClient(app) as test_client:
        yield test_client
    limiter.enabled = old_shared
    forensics_limiter.enabled = old_forensics


@pytest.fixture(autouse=True)
def _reject_side_effects(monkeypatch: pytest.MonkeyPatch) -> None:
    class ForbiddenSideEffect:
        def __init__(self, *_args: object, **_kwargs: object) -> None:
            raise AssertionError("reader authorization ran after a database/task side effect")

    for module in (vr_api, malware_api, forensics_api):
        monkeypatch.setattr(module, "UnitOfWork", ForbiddenSideEffect)
    monkeypatch.setattr(api_deps, "get_task_queue", ForbiddenSideEffect)
    monkeypatch.setattr(vr_api, "get_task_queue", ForbiddenSideEffect)
    monkeypatch.setattr(vr_api, "default_task_queue", ForbiddenSideEffect)
    monkeypatch.setattr(malware_api, "_enqueue_target_analysis", ForbiddenSideEffect)
    monkeypatch.setattr(malware_api, "_enqueue_investigation", ForbiddenSideEffect)

    def forbidden_disk_side_effect(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("reader authorization ran after a disk side effect")

    for method in ("open", "write_bytes", "write_text", "mkdir", "unlink"):
        monkeypatch.setattr(Path, method, forbidden_disk_side_effect)
    monkeypatch.setattr(shutil, "rmtree", forbidden_disk_side_effect)
    monkeypatch.setattr(tempfile, "mkstemp", forbidden_disk_side_effect)
    monkeypatch.setattr(tempfile, "NamedTemporaryFile", forbidden_disk_side_effect)


@pytest.mark.parametrize(("module", "method", "path", "auth_type"), _DENIAL_CASES)
def test_reader_user_and_api_key_are_denied_before_side_effects(
    client: TestClient,
    module: str,
    method: str,
    path: str,
    auth_type: str,
) -> None:
    def reader() -> AuthContext:
        return AuthContext(
            user_id="reader-user",
            role="reader",
            auth_type=auth_type,
            team_id="reader-team",
        )

    app = cast(FastAPI, client.app)
    app.dependency_overrides[require_user_or_api_key] = reader
    concrete_path = path
    for parameter in (
        "project_id", "finding_id", "workspace_id", "target_id", "investigation_id",
        "outcome_id", "request_id", "branch_id", "pattern_id", "submission_id",
        "campaign_id", "proposal_id", "crash_id", "message_id", "family_id",
        "playbook_id", "writeup_id", "directive_id", "evidence_id", "suppression_id",
    ):
        concrete_path = concrete_path.replace("{" + parameter + "}", "missing")
    response = client.request(method, f"/{module}{concrete_path}", json={})
    assert response.status_code == 403, response.text


@pytest.mark.parametrize(
    ("module", "method", "path"),
    sorted(_READER_POST_ROUTES),
)
@pytest.mark.parametrize("auth_type", ("user", "api_key"))
def test_intentional_reader_post_reads_remain_available(
    client: TestClient,
    module: str,
    method: str,
    path: str,
    auth_type: str,
) -> None:
    def reader() -> AuthContext:
        return AuthContext(
            user_id="reader-user",
            role="reader",
            auth_type=auth_type,
            team_id="reader-team",
        )

    app = cast(FastAPI, client.app)
    app.dependency_overrides[require_user_or_api_key] = reader
    response = client.request(
        method,
        f"/{module}{path.replace('{project_id}', 'missing')}",
        json={},
    )
    # Invalid required bodies stop at request validation. A 403 here would mean
    # the read-only retrieval route had accidentally joined the mutation policy.
    assert response.status_code == 422, response.text
