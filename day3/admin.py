"""Public usage summary. Never forward upstream account metadata or errors."""
import math
from datetime import datetime, timezone

import httpx
from fastapi.responses import JSONResponse

FIELDS = ("limit", "limit_remaining", "usage", "usage_daily", "usage_weekly", "usage_monthly")


async def usage_summary(key):
    if not key:
        return JSONResponse({}, status_code=503)
    try:
        async with httpx.AsyncClient(timeout=12, trust_env=False) as client:
            response = await client.get("https://openrouter.ai/api/v1/key",
                                        headers={"Authorization": f"Bearer {key}"})
        if response.status_code != 200:
            return JSONResponse({}, status_code=response.status_code if response.status_code in (401, 403, 429) else 502)
        data = response.json()["data"]
        result = {k: data.get(k) for k in FIELDS}
        for k, value in result.items():
            if value is None and k in ("limit", "limit_remaining") and data["limit"] is None:
                continue
            if type(value) not in (int, float) or not math.isfinite(value):
                raise ValueError()
        reset = data["limit_reset"]
        if reset not in (None, "daily", "weekly", "monthly"):
            raise ValueError()
        return {**result, "reset": reset, "checked": datetime.now(timezone.utc).isoformat()}
    except (httpx.HTTPError, KeyError, ValueError, TypeError, AttributeError):
        return JSONResponse({}, status_code=502)
