"""/healthz answers without Flask or the database; the rest is untouched."""

from wsgiref.util import setup_testing_defaults

import pytest

import liveness


def call(path, method="GET"):
    def inner(environ, start_response):
        start_response("418 inner", [])
        return [b"inner"]

    environ = {"PATH_INFO": path, "REQUEST_METHOD": method}
    setup_testing_defaults(environ)
    seen = []
    body = b"".join(liveness.wrap(inner)(environ, lambda status, headers: seen.append(status)))
    return seen[0], body


def test_healthz_answers_by_itself():
    assert call("/healthz") == ("200 OK", b"ok\n")
    assert call("/healthz", "HEAD") == ("200 OK", b"")


@pytest.mark.parametrize("path, method", [("/api/configuration", "GET"), ("/healthz/x", "GET"), ("/healthz", "POST")])
def test_everything_else_passes_through(path, method):
    assert call(path, method) == ("418 inner", b"inner")
