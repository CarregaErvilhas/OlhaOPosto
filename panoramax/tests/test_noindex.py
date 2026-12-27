"""Search engines may index the photos, and nothing else on this host."""

from wsgiref.util import setup_testing_defaults

import pytest

import noindex


def robots(headers):
    def inner(environ, start_response):
        start_response("200 OK", headers)
        return [b""]

    environ = {}
    setup_testing_defaults(environ)
    seen = []
    list(noindex.wrap(inner)(environ, lambda status, sent: seen.extend(sent)))
    assert seen[: len(headers)] == headers
    return [value for name, value in seen if name == "X-Robots-Tag"]


@pytest.mark.parametrize("kind", ["text/html; charset=utf-8", "application/json", "application/geo+json", "text/plain", "application/vnd.mapbox-vector-tile"])
def test_everything_but_photos_is_noindex(kind):
    assert robots([("Content-Type", kind)]) == ["noindex"]


@pytest.mark.parametrize("headers", [[("Content-Type", "image/jpeg")], [("content-type", "image/webp")], [("ETag", "x")]])
def test_photos_and_their_304_are_left_alone(headers):
    assert robots(headers) == []


def test_the_real_app(app):
    client = app.test_client()
    app.wsgi_app, stock = noindex.wrap(app.wsgi_app), app.wsgi_app
    try:
        for path in ("/viewer", "/api/docs/specs.json", "/no-such-page"):
            assert client.get(path).headers.get("X-Robots-Tag") == "noindex", path
    finally:
        app.wsgi_app = stock
