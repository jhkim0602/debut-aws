"""Tests for SSRF guard validation."""

import pytest

from src.infrastructure.ssrf_guard import (
    SSRFBlockedError,
    validate_ip,
    validate_url,
    validate_redirect,
)


class TestValidateIP:
    """Tests for IP validation against blocked ranges."""

    def test_blocks_private_10_network(self):
        with pytest.raises(SSRFBlockedError):
            validate_ip("10.0.0.1")

    def test_blocks_private_172_network(self):
        with pytest.raises(SSRFBlockedError):
            validate_ip("172.16.0.1")

    def test_blocks_private_192_168_network(self):
        with pytest.raises(SSRFBlockedError):
            validate_ip("192.168.1.1")

    def test_blocks_link_local(self):
        with pytest.raises(SSRFBlockedError):
            validate_ip("169.254.169.254")

    def test_blocks_loopback(self):
        with pytest.raises(SSRFBlockedError):
            validate_ip("127.0.0.1")

    def test_blocks_unspecified(self):
        with pytest.raises(SSRFBlockedError):
            validate_ip("0.0.0.0")

    def test_blocks_carrier_grade_nat(self):
        with pytest.raises(SSRFBlockedError):
            validate_ip("100.64.0.1")

    def test_blocks_benchmarking(self):
        with pytest.raises(SSRFBlockedError):
            validate_ip("198.18.0.1")

    def test_blocks_multicast(self):
        with pytest.raises(SSRFBlockedError):
            validate_ip("224.0.0.1")

    def test_allows_public_ip(self):
        validate_ip("8.8.8.8")  # Should not raise

    def test_allows_public_ip_2(self):
        validate_ip("104.16.0.1")  # Should not raise

    def test_blocks_ipv6_loopback(self):
        with pytest.raises(SSRFBlockedError):
            validate_ip("::1")

    def test_blocks_ipv6_unique_local(self):
        with pytest.raises(SSRFBlockedError):
            validate_ip("fc00::1")

    def test_blocks_ipv6_link_local(self):
        with pytest.raises(SSRFBlockedError):
            validate_ip("fe80::1")

    def test_blocks_ipv4_mapped_ipv6(self):
        """IPv4-mapped IPv6 addresses should check the IPv4 part."""
        with pytest.raises(SSRFBlockedError):
            validate_ip("::ffff:127.0.0.1")


class TestValidateURL:
    """Tests for URL validation."""

    def test_blocks_ftp_scheme(self):
        with pytest.raises(SSRFBlockedError):
            validate_url("ftp://example.com/file")

    def test_blocks_file_scheme(self):
        with pytest.raises(SSRFBlockedError):
            validate_url("file:///etc/passwd")

    def test_blocks_javascript_scheme(self):
        with pytest.raises(SSRFBlockedError):
            validate_url("javascript:alert(1)")

    def test_allows_https(self):
        validate_url("https://example.com/path")

    def test_allows_http(self):
        validate_url("http://example.com/path")

    def test_blocks_no_hostname(self):
        with pytest.raises(SSRFBlockedError):
            validate_url("https:///path")

    def test_enforces_domain_allowlist(self):
        with pytest.raises(SSRFBlockedError):
            validate_url("https://evil.com/jobs", allowed_domains=["wanted.co.kr"])

    def test_allows_domain_in_allowlist(self):
        validate_url("https://wanted.co.kr/jobs", allowed_domains=["wanted.co.kr"])

    def test_allows_subdomain_of_allowed(self):
        validate_url("https://api.wanted.co.kr/v1", allowed_domains=["wanted.co.kr"])


class TestValidateRedirect:
    """Tests for redirect validation."""

    def test_blocks_redirect_to_private_ip(self):
        with pytest.raises(SSRFBlockedError):
            validate_redirect(
                "https://wanted.co.kr/jobs",
                "http://192.168.1.1/internal",
                allowed_domains=["wanted.co.kr"],
            )

    def test_blocks_redirect_to_disallowed_domain(self):
        with pytest.raises(SSRFBlockedError):
            validate_redirect(
                "https://wanted.co.kr/jobs",
                "https://evil.com/phish",
                allowed_domains=["wanted.co.kr"],
            )
