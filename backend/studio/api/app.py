"""FastAPI application: ``uvicorn studio.api.app:app``.

The gateway never runs inference. It validates requests, writes jobs to the queue, serves
media, and relays worker events over WebSockets. The internal ComfyUI server stays on
127.0.0.1 and is never proxied.
"""

from __future__ import annotations

import logging
import time
import uuid
from collections import defaultdict, deque
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.utils import get_openapi
from fastapi.responses import JSONResponse
from pydantic.json_schema import models_json_schema

from studio import __version__, accounts, localauth
from studio.api import errors
from studio.api.downloads import manager
from studio.api.events import hub
from studio.api.routes_accounts import router as accounts_router
from studio.api.routes_auth import router as auth_router
from studio.api.routes_films import router as films_router
from studio.api.routes_jobs import router as jobs_router
from studio.api.routes_media import router as media_router
from studio.api.routes_models import router as models_router
from studio.api.routes_personas import router as personas_router
from studio.api.routes_pixel import router as pixel_router
from studio.api.routes_presets import router as presets_router
from studio.api.routes_system import router as system_router
from studio.api.routes_ws import router as ws_router
from studio.api.schemas import WS_MODELS
from studio.config import get_settings
from studio.db import init_db

log = logging.getLogger("studio.api")
STRICT_PATHS = {"/api/v1/auth/pair": 10, "/api/v1/auth/refresh": 30,
                "/api/v1/account/login": 10, "/api/v1/account/register": 5,
                "/api/v1/account/verify": 10, "/api/v1/account/resend": 5}


@asynccontextmanager
async def lifespan(_: FastAPI):
    s = get_settings()
    s.ensure_dirs()
    if s.account_mode:
        accounts.initialize()
        localauth.write_token()
        log.info("account gateway ready; legacy inference routes disabled")
        yield
        return
    init_db()
    localauth.write_token()
    manager.recover()
    await hub.start()
    log.info("gateway ready on %s:%s", s.api_host, s.api_port)
    yield
    await hub.stop()


def create_app() -> FastAPI:
    s = get_settings()
    app = FastAPI(
        title="Local AI Studio API", version=__version__, lifespan=lifespan,
        docs_url="/api/docs", redoc_url=None, openapi_url="/api/openapi.json",
    )
    errors.install(app)
    if s.account_mode:
        @app.get("/api/v1/health", tags=["system"])
        def account_health() -> dict:
            return {"status": "ok", "version": __version__, "auth_mode": "email"}
    if s.cors_origins:
        app.add_middleware(CORSMiddleware, allow_origins=s.cors_origins, allow_methods=["*"],
                           allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "Range"])

    buckets: dict[tuple[str, str], deque] = defaultdict(deque)

    @app.middleware("http")
    async def request_context(request: Request, call_next):
        rid = request.headers.get("x-request-id") or uuid.uuid4().hex[:16]
        request.state.request_id = rid[:64]
        ip = request.client.host if request.client else "?"
        path = request.url.path
        if s.account_mode and request.method == "OPTIONS" and request.headers.get("origin") in s.cors_origins:
            return await call_next(request)
        if s.account_mode and request.url.scheme != "https" and ip not in ("127.0.0.1", "::1", "testclient"):
            return JSONResponse({"error": {"code": "https_required", "message": "HTTPS required"}}, status_code=403)
        if s.account_mode:
            public = {"/api/v1/health", "/api/v1/account/register", "/api/v1/account/verify",
                      "/api/v1/account/resend", "/api/v1/account/login", "/api/v1/account/refresh",
                      "/api/v1/account/reviewers", "/api/docs", "/api/openapi.json"}
            user = None
            if path not in public:
                bearer = request.headers.get("authorization", "")
                user = accounts.account_for_token(bearer[7:].strip() if bearer.lower().startswith("bearer ") else "")
                if not user:
                    return JSONResponse({"error": {"code": "unauthorized", "message": "verified account required"}},
                                        status_code=401)
            if path.startswith("/api/v1/system/") and path not in (
                    "/api/v1/system/info", "/api/v1/system/gpu", "/api/v1/system/memory",
                    "/api/v1/system/version", "/api/v1/system/storage",
                    "/api/v1/system/settings", "/api/v1/system/queue/pause",
                    "/api/v1/system/queue/resume"):
                return JSONResponse({"error": {"code": "forbidden", "message": "owner-only control"}}, status_code=403)
            if request.method not in ("GET", "HEAD") and (path.startswith("/api/v1/models/") or
                                                             path.startswith("/api/v1/downloads")):
                return JSONResponse({"error": {"code": "forbidden", "message": "owner-only model control"}},
                                    status_code=403)
        limit = STRICT_PATHS.get(path, s.rate_limit_per_minute)
        key = (ip, path if path in STRICT_PATHS else "*")
        nowt = time.monotonic()
        q = buckets[key]
        while q and nowt - q[0] > 60:
            q.popleft()
        if len(q) >= limit:
            return JSONResponse(
                {"error": {"code": "rate_limited", "message": "too many requests", "details": None},
                 "request_id": request.state.request_id},
                status_code=429, headers={"Retry-After": "30"},
            )
        q.append(nowt)
        t0 = time.monotonic()
        if s.account_mode and user:
            with accounts.scope(user["id"]):
                response = await call_next(request)
        else:
            response = await call_next(request)
        response.headers["X-Request-ID"] = request.state.request_id
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        if not path.startswith("/api/v1/media/") or "stream" not in path:
            log.info("%s %s %s %.0fms rid=%s", request.method, path, response.status_code,
                     (time.monotonic() - t0) * 1000, request.state.request_id)
        return response

    if s.account_mode:
        routes = (accounts_router, system_router, models_router, jobs_router, films_router, personas_router,
                  media_router, presets_router, pixel_router)
    else:
        routes = (system_router, auth_router, models_router, jobs_router, films_router, personas_router,
                  media_router, presets_router, pixel_router, ws_router)
    for r in routes:
        app.include_router(r)

    def openapi_with_ws() -> dict:
        """OpenAPI plus the WebSocket message models, so clients get typed WS messages too."""
        if app.openapi_schema:
            return app.openapi_schema
        schema = get_openapi(title=app.title, version=app.version, routes=app.routes)
        _, defs = models_json_schema([(m, "serialization") for m in WS_MODELS],
                                     ref_template="#/components/schemas/{model}")
        schema.setdefault("components", {}).setdefault("schemas", {}).update(defs.get("$defs", {}))
        app.openapi_schema = schema
        return schema

    app.openapi = openapi_with_ws  # type: ignore[method-assign]
    return app


app = create_app()
