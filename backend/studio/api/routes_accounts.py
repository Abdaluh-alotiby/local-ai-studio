"""Account entry points; all private data resolves from the authenticated user ID."""

from __future__ import annotations

import hmac
import secrets
import time

from fastapi import APIRouter, Depends, File, Header, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from studio import accounts
from studio.api.deps import require_local_bootstrap
from studio.api.errors import ApiError
from studio.config import get_settings
from studio.jobqueue import DREAMER_TASKS

router = APIRouter(prefix="/api/v1/account", tags=["accounts"])


class Credentials(BaseModel):
    email: str = Field(max_length=255)
    password: str = Field(min_length=8, max_length=256)


class Verify(BaseModel):
    email: str
    code: str = Field(pattern=r"^\d{6}$")


def email(value: str) -> str:
    value = value.strip().lower()
    if not accounts.EMAIL.fullmatch(value):
        raise ApiError("invalid_email", "invalid email address", 422)
    return value


def current(authorization: str | None = Header(None)) -> dict:
    token = authorization[7:].strip() if authorization and authorization.lower().startswith("bearer ") else ""
    user = accounts.account_for_token(token)
    if not user:
        raise ApiError("unauthorized", "verified account required", 401)
    return user


@router.post("/register", status_code=202)
def register(body: Credentials) -> dict:
    address = email(body.email)
    with accounts.central() as db:
        if db.execute("SELECT 1 FROM users WHERE email=?", (address,)).fetchone():
            raise ApiError("account_exists", "account already exists", 409)
        user_id = accounts.uid()
        code = f"{secrets.randbelow(1000000):06d}"
        stamp = int(time.time())
        path = accounts.user_path(user_id)
        try:
            accounts.initialize_user(user_id)
            db.execute(
                "INSERT INTO users (id,email,password_hash,verified_at,role,plan,database_ref,storage_ref,created_at) "
                "VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    user_id,
                    address,
                    accounts.password_hash(body.password),
                    None,
                    "user",
                    "free",
                    str(path / "history.sqlite3"),
                    str(path / "media"),
                    stamp,
                ),
            )
            db.execute(
                "INSERT INTO otps VALUES (?,?,?,?,?,?)", (user_id, accounts.digest(code), stamp + 600, 0, stamp, 1)
            )
            accounts.send_otp(address, code)
        except BaseException:
            accounts.remove_user_files(user_id)
            raise
    return {"verification_required": True}


@router.post("/resend", status_code=202)
def resend(body: Credentials) -> dict:
    address = email(body.email)
    with accounts.central() as db:
        user = db.execute("SELECT * FROM users WHERE email=?", (address,)).fetchone()
        if (not user or user["disabled_at"] is not None or
                not accounts.password_ok(body.password, user["password_hash"]) or user["verified_at"]):
            raise ApiError("unauthorized", "invalid account", 401)
        row = db.execute("SELECT * FROM otps WHERE user_id=?", (user["id"],)).fetchone()
        stamp = int(time.time())
        if row and (stamp - row["sent_at"] < 60 or row["sends"] >= 5 and stamp - row["sent_at"] < 3600):
            raise ApiError("rate_limited", "wait before requesting another code", 429)
        code = f"{secrets.randbelow(1000000):06d}"
        sends = row["sends"] + 1 if row and stamp - row["sent_at"] < 3600 else 1
        accounts.send_otp(address, code)
        db.execute(
            "INSERT INTO otps VALUES (?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET "
            "hash=excluded.hash,expires_at=excluded.expires_at,attempts=0,sent_at=excluded.sent_at,sends=excluded.sends",
            (user["id"], accounts.digest(code), stamp + 600, 0, stamp, sends),
        )
    return {"verification_required": True}


@router.post("/verify")
def verify(body: Verify) -> dict:
    with accounts.central() as db:
        user = db.execute("SELECT * FROM users WHERE email=?", (email(body.email),)).fetchone()
        row = db.execute("SELECT * FROM otps WHERE user_id=?", (user["id"],)).fetchone() if user else None
        if not row or row["expires_at"] < time.time() or row["attempts"] >= 5:
            raise ApiError("invalid_code", "invalid or expired code", 400)
        if not hmac.compare_digest(row["hash"], accounts.digest(body.code)):
            db.execute("UPDATE otps SET attempts=attempts+1 WHERE user_id=?", (user["id"],))
            return {"verified": False}
        db.execute("UPDATE users SET verified_at=? WHERE id=?", (int(time.time()), user["id"]))
        db.execute("DELETE FROM otps WHERE user_id=?", (user["id"],))
    return {"verified": True}


@router.post("/login")
def login(body: Credentials) -> dict:
    with accounts.central() as db:
        user = db.execute("SELECT * FROM users WHERE email=?", (email(body.email),)).fetchone()
        if (not user or user["disabled_at"] is not None or
                not accounts.password_ok(body.password, user["password_hash"])):
            raise ApiError("unauthorized", "invalid credentials", 401)
        if not user["verified_at"]:
            raise ApiError("email_unverified", "verify your email", 403)
        return accounts.issue_session(db, user["id"])


class RefreshBody(BaseModel):
    refresh_token: str


@router.post("/refresh")
def refresh(body: RefreshBody) -> dict:
    with accounts.central() as db:
        user = db.execute(
            "SELECT u.id FROM sessions s JOIN users u ON s.user_id=u.id "
            "WHERE s.token_hash=? AND s.kind='refresh' AND s.expires_at>? "
            "AND u.verified_at IS NOT NULL AND u.disabled_at IS NULL",
            (accounts.digest(body.refresh_token), int(time.time())),
        ).fetchone()
        if not user:
            raise ApiError("unauthorized", "invalid refresh token", 401)
        db.execute("DELETE FROM sessions WHERE token_hash=?", (accounts.digest(body.refresh_token),))
        return accounts.issue_session(db, user["id"])


@router.post("/logout")
def logout(user: dict = Depends(current)) -> dict:
    with accounts.central() as db:
        db.execute("DELETE FROM sessions WHERE user_id=?", (user["id"],))
    return {"ok": True}


@router.get("/me")
def me(user: dict = Depends(current)) -> dict:
    return {"id": user["id"], "device_id": user["id"], "name": user["email"], "platform": "other",
            "email": user["email"], "role": user["role"], "plan": "free", "verified": True}


@router.get("/history")
def history(user: dict = Depends(current)) -> dict:
    with accounts.user_db(user["id"]) as db:
        return {"items": [dict(row) for row in db.execute("SELECT id, task, model_id, status, created_at "
                                              "FROM jobs WHERE task NOT IN (?, ?) ORDER BY created_at DESC LIMIT 100",
                                              DREAMER_TASKS)]}


@router.post("/media", status_code=201)
async def upload(file: UploadFile = File(...), user: dict = Depends(current)) -> dict:
    from studio.db import account_factory
    from studio.media import save_upload

    data = await file.read(get_settings().max_upload_mb * 1024 * 1024 + 1)
    if len(data) > get_settings().max_upload_mb * 1024 * 1024:
        raise ApiError("too_large", "file too large", 413)
    with accounts.scope(user["id"]):
        with account_factory().begin() as db:
            m = save_upload(db, data, file.filename)
            return {"id": m.id, "kind": "image"}


@router.get("/media/{media_id}")
def get_media(media_id: str, user: dict = Depends(current)) -> FileResponse:
    with accounts.user_db(user["id"]) as db:
        row = db.execute("SELECT * FROM media WHERE id=?", (media_id,)).fetchone()
    if not row or row["kind"] not in accounts.KINDS:
        raise ApiError("not_found", "media not found", 404)
    path = (accounts.user_path(user["id"]) / "media" / row["rel_path"]).resolve()
    if not path.is_relative_to((accounts.user_path(user["id"]) / "media").resolve()):
        raise ApiError("not_found", "media not found", 404)
    if not path.is_file():
        raise ApiError("not_found", "media not found", 404)
    return FileResponse(path, media_type=row["mime"], headers={"Cache-Control": "private, no-store"})


@router.post("/media/{media_id}/report")
def report(media_id: str, reason: str = "reported", user: dict = Depends(current)) -> dict:
    with accounts.user_db(user["id"]) as db:
        if not db.execute("SELECT 1 FROM media WHERE id=?", (media_id,)).fetchone():
            raise ApiError("not_found", "media not found", 404)
    flag_id = accounts.uid()
    with accounts.central() as db:
        db.execute(
            "INSERT INTO flags VALUES (?,?,?,?,?,?)",
            (flag_id, user["id"], media_id, reason[:200], "open", int(time.time())),
        )
    return {"flag_id": flag_id}


@router.get("/flags/{flag_id}")
def review(flag_id: str, user: dict = Depends(current)) -> dict:
    if user["role"] != "reviewer":
        raise ApiError("forbidden", "reviewer role required", 403)
    with accounts.central() as db:
        flag = db.execute("SELECT * FROM flags WHERE id=? AND status='open'", (flag_id,)).fetchone()
        if not flag:
            raise ApiError("not_found", "open flag not found", 404)
        with accounts.user_db(flag["user_id"]) as private:
            media = private.execute("SELECT * FROM media WHERE id=?", (flag["media_id"],)).fetchone()
            job = (
                private.execute("SELECT * FROM jobs WHERE id=?", (media["job_id"],)).fetchone()
                if media and media["job_id"]
                else None
            )
        db.execute(
            "INSERT INTO audit VALUES (?,?,?,?,?,?)",
            (accounts.uid(), user["id"], "flag.review", flag_id, flag["user_id"], int(time.time())),
        )
        return {"flag": dict(flag), "media": dict(media) if media else None, "job": dict(job) if job else None}


@router.get("/flags/{flag_id}/media")
def flagged_media(flag_id: str, user: dict = Depends(current)) -> FileResponse:
    if user["role"] != "reviewer":
        raise ApiError("forbidden", "reviewer role required", 403)
    with accounts.central() as db:
        flag = db.execute("SELECT * FROM flags WHERE id=? AND status='open'", (flag_id,)).fetchone()
        if not flag:
            raise ApiError("not_found", "open flag not found", 404)
        with accounts.user_db(flag["user_id"]) as private:
            media = private.execute("SELECT * FROM media WHERE id=?", (flag["media_id"],)).fetchone()
        if not media or media["kind"] not in accounts.KINDS:
            raise ApiError("not_found", "flagged media not found", 404)
        media_root = (accounts.user_path(flag["user_id"]) / "media").resolve()
        path = (media_root / media["rel_path"]).resolve()
        if not path.is_relative_to(media_root):
            raise ApiError("not_found", "flagged media not found", 404)
        if not path.is_file():
            raise ApiError("not_found", "flagged media not found", 404)
        db.execute(
            "INSERT INTO audit VALUES (?,?,?,?,?,?)",
            (accounts.uid(), user["id"], "flag.media_access", flag_id, flag["user_id"], int(time.time())),
        )
    return FileResponse(path, media_type=media["mime"], headers={"Cache-Control": "private, no-store"})


class ReviewerGrant(BaseModel):
    email: str


@router.post("/reviewers", dependencies=[Depends(require_local_bootstrap)])
def grant_reviewer(body: ReviewerGrant) -> dict:
    with accounts.central() as db:
        user = db.execute(
            "SELECT id FROM users WHERE email=? AND verified_at IS NOT NULL", (email(body.email),)
        ).fetchone()
        if not user:
            raise ApiError("not_found", "verified user not found", 404)
        db.execute("UPDATE users SET role='reviewer' WHERE id=?", (user["id"],))
        db.execute(
            "INSERT INTO audit VALUES (?,?,?,?,?,?)",
            (accounts.uid(), None, "reviewer.granted", None, user["id"], int(time.time())),
        )
    return {"granted": True}


@router.delete("/me")
def delete_account(user: dict = Depends(current)) -> dict:
    with accounts.user_db(user["id"]) as private:
        active = private.execute(
            "SELECT 1 FROM jobs WHERE status NOT IN ('completed','failed','cancelled','interrupted') LIMIT 1"
        ).fetchone()
        active_film = private.execute(
            "SELECT 1 FROM films WHERE status IN ('planning','framing','filming','assembling') LIMIT 1"
        ).fetchone()
        active_persona = private.execute(
            "SELECT 1 FROM personas WHERE status='building' AND deleted_at IS NULL LIMIT 1"
        ).fetchone()
    if active or active_film or active_persona:
        raise ApiError("jobs_active", "cancel active jobs before deleting the account", 409)
    with accounts.central() as db:
        db.execute("UPDATE users SET disabled_at=? WHERE id=?", (int(time.time()), user["id"]))
        db.execute("DELETE FROM sessions WHERE user_id=?", (user["id"],))
    accounts.remove_user_files(user["id"])
    with accounts.central() as db:
        db.execute("DELETE FROM flags WHERE user_id=?", (user["id"],))
        db.execute("DELETE FROM users WHERE id=?", (user["id"],))
    return {"deleted": True}
