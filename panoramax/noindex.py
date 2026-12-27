"""Keep Panoramax out of the search engines, photos excepted.

The pages people should find are the ones on olhaoposto.ocarroeletrico.com. The
viewer, the API and its docs have nothing of their own to show in a result. The
photos stay: the sitemap there points at them, as the images of those pages.

A header and not a robots.txt Disallow, which would stop the search engines
from reading it (and from fetching the photos).
"""

HEADER = ("X-Robots-Tag", "noindex")


def wrap(wsgi_app):
    """Add the header to every response with a body type that is not an image."""

    def app(environ, start_response):
        def start(status, headers, exc_info=None):
            kind = next((value for name, value in headers if name.lower() == "content-type"), "")
            # No type: a 304, whose headers replace the ones kept with the photo.
            if kind and not kind.lower().startswith("image/"):
                headers = [*headers, HEADER]
            return start_response(status, headers, exc_info) if exc_info else start_response(status, headers)

        return wsgi_app(environ, start)

    return app
