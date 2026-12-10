"""Store isolation tests that do not need a local HTTP socket."""

import pytest
from pydantic import ValidationError

from studio import accounts, config
from studio.api import routes_accounts as routes
from studio.api import routes_jobs, routes_media
from studio.api.errors import ApiError
from studio.db import Device, Job, Media, session_scope
from studio.jobqueue import claim_next
from studio.supervisor import _process_commands


def test_user_databases_are_separate(tmp_path, monkeypatch):
    monkeypatch.setenv("LAS_DATA_DIR", str(tmp_path))
    config.get_settings.cache_clear()
    try:
        accounts.initialize()
        a, b = accounts.uid(), accounts.uid()
        accounts.initialize_user(a)
        accounts.initialize_user(b)
        with accounts.scope(a), session_scope() as db:
            db.add(Job(task="text_to_image", model_id="model", params={"prompt": "private prompt"}))
        with accounts.user_db(b) as db:
            assert db.execute("SELECT * FROM jobs").fetchall() == []
        with accounts.central() as db:
            names = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            assert "jobs" not in names and "media" not in names
        assert accounts.password_ok("correct-password-123", accounts.password_hash("correct-password-123"))
        assert not accounts.password_ok("wrong-password", accounts.password_hash("correct-password-123"))
    finally:
        config.get_settings.cache_clear()


def test_account_password_minimum_is_eight_characters():
    valid = "12345678"
    assert routes.Credentials(email="test@example.org", password=valid).password == valid
    with pytest.raises(ValidationError):
        routes.Credentials(email="test@example.org", password="1234567")  # noqa: S106


def test_supervisor_uses_worker_with_isolated_accounts(monkeypatch):
    from studio.api.app import create_app

    account = config.Settings(account_mode=True)
    local = config.Settings(account_mode=False)
    assert list(_process_commands(account)) == ["gateway", "worker"]
    assert list(_process_commands(local)) == ["gateway", "worker"]
    monkeypatch.setattr("studio.api.app.get_settings", lambda: account)
    account_paths = create_app().openapi()["paths"]
    assert "/api/v1/account/register" in account_paths
    assert "/api/v1/auth/pairing-code" not in account_paths
    assert "/api/v1/jobs" in account_paths
    assert "/api/v1/ws/jobs" not in account_paths


def test_free_registration_verification_and_session(tmp_path, monkeypatch):
    monkeypatch.setenv("LAS_DATA_DIR", str(tmp_path))
    codes = {}
    monkeypatch.setattr(accounts, "send_otp", lambda address, code: codes.__setitem__(address, code))
    config.get_settings.cache_clear()
    try:
        accounts.initialize()
        credentials = routes.Credentials(email="Person@Example.org", password="correct-password-123")  # noqa: S106
        assert routes.register(credentials)["verification_required"]
        with pytest.raises(ApiError) as unverified:
            routes.login(credentials)
        assert unverified.value.status == 403
        assert routes.verify(routes.Verify(email=credentials.email, code=codes["person@example.org"])) == {
            "verified": True
        }
        pair = routes.login(credentials)
        token = pair["access_token"]
        rotated = routes.refresh(routes.RefreshBody(refresh_token=pair["refresh_token"]))
        assert rotated["access_token"]
        user = routes.current("Bearer " + token)
        assert user["email"] == "person@example.org"
        assert user["plan"] == "free"
        with accounts.central() as db:
            db.execute("UPDATE users SET disabled_at=? WHERE id=?", (1, user["id"]))
        with pytest.raises(ApiError) as disabled:
            routes.login(credentials)
        assert disabled.value.status == 401
        with pytest.raises(ApiError) as refresh_disabled:
            routes.refresh(routes.RefreshBody(refresh_token=rotated["refresh_token"]))
        assert refresh_disabled.value.status == 401
        with pytest.raises(ApiError) as revoked:
            routes.current("Bearer " + token)
        assert revoked.value.status == 401
    finally:
        config.get_settings.cache_clear()


def test_media_and_moderation_are_scoped(tmp_path, monkeypatch):
    monkeypatch.setenv("LAS_DATA_DIR", str(tmp_path))
    config.get_settings.cache_clear()
    try:
        accounts.initialize()
        owner, stranger = accounts.uid(), accounts.uid()
        accounts.initialize_user(owner)
        accounts.initialize_user(stranger)
        mid = accounts.uid()
        filename = mid + ".png"
        (accounts.user_path(owner) / "media" / "image" / filename).write_bytes(b"image bytes")
        with accounts.scope(owner), session_scope() as db:
            db.add(Media(id=mid, kind="image", role="input", rel_path=f"image/{filename}", mime="image/png",
                         bytes=11))
        with pytest.raises(ApiError) as missing:
            routes.get_media(mid, {"id": stranger, "role": "user"})
        assert missing.value.status == 404
        assert routes.get_media(mid, {"id": owner, "role": "user"}).path.name == filename
        flag = accounts.uid()
        with accounts.central() as db:
            db.execute(
                "INSERT INTO users (id,email,password_hash,verified_at,role,plan,database_ref,storage_ref,created_at) "
                "VALUES (?,?,?,?,?,?,?,?,?)",
                (owner, "owner@example.org", "test", 1, "user", "free", "db", "media", 1),
            )
            db.execute("INSERT INTO flags VALUES (?,?,?,?,?,?)", (flag, owner, mid, "reported", "open", 1))
        with pytest.raises(ApiError) as forbidden:
            routes.review(flag, {"id": stranger, "role": "user"})
        assert forbidden.value.status == 403
        reviewer = {"id": stranger, "role": "reviewer"}
        assert routes.review(flag, reviewer)["media"]["id"] == mid
        assert routes.flagged_media(flag, reviewer).path.name == filename
        with accounts.central() as db:
            assert db.execute("SELECT COUNT(*) FROM audit WHERE flag_id=?", (flag,)).fetchone()[0] == 2
    finally:
        config.get_settings.cache_clear()


def test_job_queue_and_media_reject_cross_account_ids(tmp_path, monkeypatch):
    monkeypatch.setenv("LAS_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("LAS_ACCOUNT_MODE", "true")
    config.get_settings.cache_clear()
    try:
        accounts.initialize()
        first, second = accounts.uid(), accounts.uid()
        accounts.initialize_user(first)
        accounts.initialize_user(second)
        media_id = accounts.uid()
        with accounts.scope(first), session_scope() as db:
            dev = db.get(Device, first)
            job = routes_jobs._submit(
                db, dev, routes_jobs.JobBody(task="text_to_image", params={"prompt": "A tree"}), None
            )
            job_id = job["job"]["id"]
            db.add(Media(id=media_id, kind="image", role="input", rel_path="image/input.png",
                         mime="image/png", bytes=4))
        with accounts.scope(second), session_scope() as db:
            dev = db.get(Device, second)
            assert routes_jobs.list_jobs(status=None, limit=50, before=None, db=db, _=dev)["items"] == []
            with pytest.raises(ApiError) as missing_job:
                routes_jobs.get_job(job_id, db=db, _=dev)
            assert missing_job.value.status == 404
            with pytest.raises(ApiError) as missing_media:
                routes_media.get_media(media_id, db=db, _=dev)
            assert missing_media.value.status == 404
            assert claim_next(db) is None
        with accounts.scope(first), session_scope() as db:
            assert claim_next(db).id == job_id
    finally:
        config.get_settings.cache_clear()


def test_deletion_blocks_active_work_and_removes_only_the_owner(tmp_path, monkeypatch):
    monkeypatch.setenv("LAS_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("LAS_ACCOUNT_MODE", "true")
    codes = {}
    monkeypatch.setattr(accounts, "send_otp", lambda address, code: codes.__setitem__(address, code))
    config.get_settings.cache_clear()
    try:
        accounts.initialize()
        owners = []
        for address in ("owner@example.org", "other@example.org"):
            credentials = routes.Credentials(email=address, password="correct-password-123")  # noqa: S106
            routes.register(credentials)
            routes.verify(routes.Verify(email=address, code=codes[address]))
            tokens = routes.login(credentials)
            owners.append(routes.current("Bearer " + tokens["access_token"]))
        owner, other = owners
        with accounts.scope(owner["id"]), session_scope() as db:
            db.add(Job(task="text_to_image", model_id="model", status="queued", params={"prompt": "private"}))
        with pytest.raises(ApiError) as active:
            routes.delete_account(owner)
        assert active.value.status == 409
        with accounts.scope(owner["id"]), session_scope() as db:
            job = db.query(Job).first()
            job.status = "cancelled"
        assert routes.delete_account(owner) == {"deleted": True}
        assert not accounts.user_path(owner["id"]).exists()
        assert accounts.user_path(other["id"]).exists()
        with accounts.central() as db:
            assert db.execute("SELECT 1 FROM users WHERE id=?", (owner["id"],)).fetchone() is None
    finally:
        config.get_settings.cache_clear()


def test_otp_expiry_attempt_limit_and_resend_cooldown(tmp_path, monkeypatch):
    monkeypatch.setenv("LAS_DATA_DIR", str(tmp_path))
    codes = {}
    monkeypatch.setattr(accounts, "send_otp", lambda address, code: codes.__setitem__(address, code))
    config.get_settings.cache_clear()
    try:
        accounts.initialize()
        credentials = routes.Credentials(email="test@example.org", password="correct-password-123")  # noqa: S106
        routes.register(credentials)
        with pytest.raises(ApiError) as cooldown:
            routes.resend(credentials)
        assert cooldown.value.status == 429
        with accounts.central() as db:
            db.execute("UPDATE otps SET expires_at=1, sent_at=1")
        with pytest.raises(ApiError) as expired:
            routes.verify(routes.Verify(email=credentials.email, code=codes[credentials.email]))
        assert expired.value.status == 400
        routes.resend(credentials)
        incorrect = "000000" if codes[credentials.email] != "000000" else "111111"
        for _ in range(5):
            assert routes.verify(routes.Verify(email=credentials.email, code=incorrect))["verified"] is False
        with pytest.raises(ApiError) as locked:
            routes.verify(routes.Verify(email=credentials.email, code=codes[credentials.email]))
        assert locked.value.status == 400
    finally:
        config.get_settings.cache_clear()
