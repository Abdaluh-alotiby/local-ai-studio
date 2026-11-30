"""Write the OpenAPI schema to a file without starting the server.

    python -m studio.api.export_openapi ../packages/types/openapi.json

`packages/types` generates its TypeScript types from this file, so the mobile and desktop
clients are compiled against exactly what the backend serves. CI regenerates it and fails if the
committed copy is stale.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from studio.api.app import create_app


def main() -> int:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "openapi.json")
    schema = create_app().openapi()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(schema, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"wrote {out} ({len(schema.get('paths', {}))} paths)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
