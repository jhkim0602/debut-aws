"""SSRF Guard - validates URLs and resolved IPs against blocked ranges."""

from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urlparse

import structlog

logger = structlog.get_logger()

# All blocked network ranges per business-logic-model SS5.1
BLOCKED_NETWORKS_V4 = [
    ipaddress.IPv4Network("10.0.0.0/8"),
    ipaddress.IPv4Network("172.16.0.0/12"),
    ipaddress.IPv4Network("192.168.0.0/16"),
    ipaddress.IPv4Network("169.254.0.0/16"),
    ipaddress.IPv4Network("127.0.0.0/8"),
    ipaddress.IPv4Network("0.0.0.0/8"),
    ipaddress.IPv4Network("100.64.0.0/10"),
    ipaddress.IPv4Network("192.0.0.0/24"),
    ipaddress.IPv4Network("198.18.0.0/15"),
    ipaddress.IPv4Network("224.0.0.0/4"),
    ipaddress.IPv4Network("240.0.0.0/4"),
]

BLOCKED_NETWORKS_V6 = [
    ipaddress.IPv6Network("::1/128"),
    ipaddress.IPv6Network("fc00::/7"),
    ipaddress.IPv6Network("fe80::/10"),
]

ALLOWED_SCHEMES = {"http", "https"}


class SSRFBlockedError(Exception):
    """Raised when a URL or resolved IP is blocked by SSRF policy."""

    def __init__(self, reason: str) -> None:
        self.reason = reason
        super().__init__(reason)


def validate_ip(ip_str: str) -> None:
    """Validate a single IP address against blocked ranges.

    Raises SSRFBlockedError if the IP is in a blocked range.
    """
    try:
        addr = ipaddress.ip_address(ip_str)
    except ValueError:
        return  # Not a valid IP, skip check

    if isinstance(addr, ipaddress.IPv4Address):
        for network in BLOCKED_NETWORKS_V4:
            if addr in network:
                raise SSRFBlockedError(f"IP {ip_str} in blocked range {network}")
    elif isinstance(addr, ipaddress.IPv6Address):
        # Check IPv4-mapped IPv6
        if addr.ipv4_mapped:
            validate_ip(str(addr.ipv4_mapped))
            return
        for network in BLOCKED_NETWORKS_V6:
            if addr in network:
                raise SSRFBlockedError(f"IP {ip_str} in blocked range {network}")


def validate_url(url: str, allowed_domains: list[str] | None = None) -> None:
    """Validate URL scheme and hostname.

    Raises SSRFBlockedError for disallowed schemes or domains.
    """
    parsed = urlparse(url)

    if parsed.scheme not in ALLOWED_SCHEMES:
        raise SSRFBlockedError(f"Blocked scheme: {parsed.scheme}")

    if not parsed.hostname:
        raise SSRFBlockedError("No hostname in URL")

    if allowed_domains:
        is_allowed = parsed.hostname in allowed_domains or any(
            parsed.hostname.endswith(f".{d}") for d in allowed_domains
        )
        if not is_allowed:
            raise SSRFBlockedError(f"Domain not in allowlist: {parsed.hostname}")

    # Check if hostname is a raw IP
    try:
        validate_ip(parsed.hostname)
    except SSRFBlockedError:
        raise


def resolve_and_validate(hostname: str) -> list[str]:
    """Resolve DNS and validate all resulting IPs.

    Returns list of safe resolved IPs.
    Raises SSRFBlockedError if any resolved IP is blocked.
    """
    try:
        addrinfo = socket.getaddrinfo(hostname, None, socket.AF_UNSPEC, socket.SOCK_STREAM)
    except socket.gaierror as e:
        raise SSRFBlockedError(f"DNS resolution failed for {hostname}: {e}")

    resolved_ips: list[str] = []
    for family, _type, _proto, _canonname, sockaddr in addrinfo:
        ip = sockaddr[0]
        validate_ip(ip)
        resolved_ips.append(ip)

    if not resolved_ips:
        raise SSRFBlockedError(f"No addresses resolved for {hostname}")

    return resolved_ips


def validate_redirect(original_url: str, redirect_url: str, allowed_domains: list[str] | None = None) -> None:
    """Re-validate a redirect target URL.

    Raises SSRFBlockedError if the redirect target is unsafe.
    """
    validate_url(redirect_url, allowed_domains)
    parsed = urlparse(redirect_url)
    if parsed.hostname:
        resolve_and_validate(parsed.hostname)
