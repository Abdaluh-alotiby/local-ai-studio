"""Call every read endpoint of the running server with real data and report any non-2xx.

    python -m studio.api_sweep

Response models make FastAPI validate every response, so a shape mismatch shows up here as a 500
with real data that unit tests may not have.
"""

from __future__ import annotations

import sys

import httpx

from studio import localauth
from studio.config import get_settings


def main() -> int:
    base = f"http://127.0.0.1:{get_settings().api_port}"
    c = httpx.Client(base_url=base, timeout=30)
    tok = c.post("/api/v1/auth/local", json={"device_name": "api-sweep"},
                 headers={localauth.HEADER: localauth.read_token() or ""}).json()["access_token"]
    c.headers["Authorization"] = f"Bearer {tok}"
    try:
        return _sweep(c)
    finally:  # revoke this run's device so sweeps don't pile up in the paired-devices list
        me = c.get("/api/v1/auth/me").json()
        c.post("/api/v1/auth/revoke", json={"device_id": me["device_id"]})


def _sweep(c: httpx.Client) -> int:
    paths = ["/api/v1/health", "/api/v1/system/version", "/api/v1/system/info", "/api/v1/system/gpu",
             "/api/v1/system/memory", "/api/v1/system/storage", "/api/v1/system/settings",
             "/api/v1/system/logs?source=worker&lines=5", "/api/v1/auth/devices", "/api/v1/auth/me",
             "/api/v1/models", "/api/v1/downloads", "/api/v1/presets", "/api/v1/collections",
             "/api/v1/jobs?limit=200", "/api/v1/media?role=all&limit=200"]
    models = c.get("/api/v1/models").json()["items"]
    for m in models:
        paths += [f"/api/v1/models/{m['id']}", f"/api/v1/models/{m['id']}/capabilities",
                  f"/api/v1/models/{m['id']}/benchmarks"]
    jobs = c.get("/api/v1/jobs?limit=200").json()["items"]
    paths += [f"/api/v1/jobs/{j['id']}" for j in jobs[:50]]
    media = c.get("/api/v1/media?role=all&limit=200").json()["items"]
    paths += [f"/api/v1/media/{m['id']}" for m in media[:50]]
    for d in c.get("/api/v1/downloads").json()["items"]:
        paths.append(f"/api/v1/downloads/{d['id']}")
    bad = 0
    for p in paths:
        r = c.get(p)
        if r.status_code >= 300:
            bad += 1
            print(f"FAIL {r.status_code} {p}: {r.text[:300]}")
    patch = c.patch("/api/v1/system/settings", json={"idle_unload_minutes": 10})
    if patch.status_code != 200:
        bad += 1
        print(f"FAIL PATCH settings {patch.status_code}: {patch.text[:200]}")
    print(f"{len(paths) + 1 - bad}/{len(paths) + 1} OK ({len(jobs)} jobs, {len(media)} media, {len(models)} models)")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
