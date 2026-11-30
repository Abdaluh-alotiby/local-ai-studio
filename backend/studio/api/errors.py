"""Consistent error responses: ``{"error": {"code", "message", "details"}, "request_id"}``."""

from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from studio.auth import AuthError
from studio.jobqueue import QueueError
from studio.media import MediaError

log = logging.getLogger("studio.api")


class ApiError(Exception):
    def __init__(self, code: str, message: str, status: int = 400, details: Any = None) -> None:
        super().__init__(message)
        self.code, self.message, self.status, self.details = code, message, status, details


def _body(request: Request, code: str, message: str, details: Any = None) -> dict[str, Any]:
    return {
        "error": {"code": code, "message": message, "details": details},
        "request_id": getattr(request.state, "request_id", None),
    }


def install(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _api(request: Request, e: ApiError):
        return JSONResponse(_body(request, e.code, e.message, e.details), status_code=e.status)

    @app.exception_handler(QueueError)
    async def _queue(request: Request, e: QueueError):
        return JSONResponse(_body(request, e.code, str(e), e.details), status_code=e.status)

    @app.exception_handler(AuthError)
    async def _auth(request: Request, e: AuthError):
        headers = {"WWW-Authenticate": "Bearer"} if e.status == 401 else None
        return JSONResponse(_body(request, e.code, str(e)), status_code=e.status, headers=headers)

    @app.exception_handler(MediaError)
    async def _media(request: Request, e: MediaError):
        return JSONResponse(_body(request, e.code, str(e)), status_code=e.status)

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, e: RequestValidationError):
        details = [{"loc": list(err.get("loc", [])), "msg": err.get("msg")} for err in e.errors()]
        return JSONResponse(_body(request, "invalid_request", "request validation failed", details), status_code=422)

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, e: StarletteHTTPException):
        code = {404: "not_found", 405: "method_not_allowed", 413: "payload_too_large"}.get(e.status_code, "http_error")
        return JSONResponse(_body(request, code, str(e.detail)), status_code=e.status_code)

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, e: Exception):
        log.exception("unhandled error (request %s)", getattr(request.state, "request_id", "?"))
        return JSONResponse(_body(request, "internal_error", "internal server error"), status_code=500)
