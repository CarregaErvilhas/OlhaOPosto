"""GET /healthz for the Zerops run.healthCheck: alive without the database.

geovisio's /api/configuration queries Postgres. As a liveness check, a database
blip failed it and took the whole site down. The deploy readinessCheck stays on
/api/configuration, which should wait for the database.
"""

PATH = "/healthz"


def wrap(wsgi_app):
    """Answer /healthz before Flask; every other request goes to wsgi_app."""

    def app(environ, start_response):
        if environ.get("PATH_INFO") != PATH or environ.get("REQUEST_METHOD") not in ("GET", "HEAD"):
            return wsgi_app(environ, start_response)
        body = b"ok\n"
        start_response(
            "200 OK",
            [
                ("Content-Type", "text/plain; charset=utf-8"),
                ("Content-Length", str(len(body))),
                ("Cache-Control", "no-store"),
            ],
        )
        return [] if environ["REQUEST_METHOD"] == "HEAD" else [body]

    return app
