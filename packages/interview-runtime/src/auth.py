"""JWT verification for AWS Cognito tokens."""

import time
from typing import Any

import httpx
from jose import JWTError, jwk, jwt

from .config import settings

_jwks_cache: dict[str, Any] = {}
_jwks_cache_time: float = 0
_JWKS_CACHE_TTL = 3600  # 1 hour


async def _get_jwks() -> dict[str, Any]:
    """Fetch and cache JWKS from Cognito."""
    global _jwks_cache, _jwks_cache_time

    now = time.time()
    if _jwks_cache and (now - _jwks_cache_time) < _JWKS_CACHE_TTL:
        return _jwks_cache

    async with httpx.AsyncClient() as client:
        resp = await client.get(settings.cognito_jwks_url)
        resp.raise_for_status()
        _jwks_cache = resp.json()
        _jwks_cache_time = now
        return _jwks_cache


def _get_signing_key(token: str, jwks: dict[str, Any]) -> str:
    """Find the signing key matching the token's kid."""
    unverified_header = jwt.get_unverified_header(token)
    kid = unverified_header.get("kid")

    for key in jwks.get("keys", []):
        if key["kid"] == kid:
            return jwk.construct(key).to_pem().decode("utf-8")

    raise JWTError(f"Key {kid} not found in JWKS")


async def verify_token(token: str) -> dict[str, Any]:
    """Verify a Cognito JWT and return claims.

    Raises JWTError on invalid token.
    """
    jwks = await _get_jwks()
    signing_key = _get_signing_key(token, jwks)

    claims = jwt.decode(
        token,
        signing_key,
        algorithms=["RS256"],
        options={"verify_aud": False},
    )

    # Cognito access tokens use 'client_id' not 'aud'
    if claims.get("token_use") not in ("access", "id"):
        raise JWTError("Invalid token_use claim")

    return claims
