"""Local CLI receipt helpers. Never included in the Moon backend."""
import json
import os
import tempfile
from pathlib import Path


def save(path, data):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, encoding="utf8", delete=False) as out:
        temporary = Path(out.name)
        try:
            json.dump(data, out, ensure_ascii=False, indent=2)
            out.flush()
            os.fsync(out.fileno())
        except BaseException:
            out.close()
            temporary.unlink(missing_ok=True)
            raise
    try:
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
