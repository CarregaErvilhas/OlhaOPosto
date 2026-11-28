"""Drift test for map_override.py, viewer side, in a real browser.

Serves the real /viewer and style.json from the patched app, with the web
viewer from the CDN at the version in panoramax/viewer/package.json, and one
picture (fixtures/picture.mvt) in the zoom 10 tile. The test passes only if
that picture is drawn, visibly, at zoom 10, where stock Panoramax draws
nothing. The basemap comes from the internet too; its font errors in the
console are normal and not checked.
"""

import json
import re
import threading

import pytest
from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import sync_playwright
from werkzeug.serving import make_server

import map_override
from conftest import FIXTURES

PICTURE = json.loads((FIXTURES / "picture.json").read_text())
TILE = (FIXTURES / "picture.mvt").read_bytes()
LANDING = (FIXTURES / "landing.json").read_text()
DOC = map_override.DOC
ZOOM = 10


@pytest.fixture(scope="module")
def base_url(patched_app):
    server = make_server("127.0.0.1", 0, patched_app, threaded=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()


def fail(what, todo):
    pytest.fail(f"{what}\nO que fazer: {todo}\nMais em {DOC}.", pytrace=False)


def test_viewer_draws_single_photo_at_zoom_10(base_url):
    version = map_override.viewer_version()
    tile_path = f"/api/map/{PICTURE['z']}/{PICTURE['x']}/{PICTURE['y']}.mvt"

    def landing(route):
        route.fulfill(status=200, content_type="application/json", body=LANDING.replace("{base}", base_url))

    def tiles(route):
        # The fixture tile for its z/x/y; every other tile is empty (no database).
        body = TILE if route.request.url.endswith(tile_path) else b""
        route.fulfill(status=200, content_type="application/vnd.mapbox-vector-tile", body=body)

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1024, "height": 768})
        page.route(re.compile(r"^http://127\.0\.0\.1:\d+/api/?(\?.*)?$"), landing)
        page.route(re.compile(r"^http://127\.0\.0\.1:\d+/api/map/\d+/\d+/\d+\.mvt$"), tiles)
        page.goto(f"{base_url}/viewer?focus=map&map={ZOOM}/{PICTURE['lat']}/{PICTURE['lon']}")

        try:
            page.wait_for_function("() => window.oopMapOverride && window.oopMapOverride.applied > 0", timeout=60_000)
        except PlaywrightError:
            state = page.evaluate("() => window.oopMapOverride || null")
            viewer = page.evaluate("() => { const v = document.getElementById('viewer'); return v ? Object.keys(v).length : null }")
            if state is None:
                fail("O script do /viewer não correu.", "ver se o /viewer ainda é o nosso template e se há erros de JavaScript.")
            if state.get("error"):
                fail(
                    f"O visualizador {version} já não expõe o mapa em `viewer.map` ({state['error']}; viewer={viewer}).",
                    "confirmar primeiro que o bundle carrega do CDN e que o componente iniciou; se sim, procurar no visualizador novo onde fica o objeto do MapLibre e mudar o script em panoramax/templates/viewer.html.",
                )
            fail(
                f"O visualizador {version} carregou mas não tem nenhuma camada `geovisio…_pictures` do tipo circle.",
                "ver os ids das camadas no visualizador novo e mudar o filtro no script em panoramax/templates/viewer.html.",
            )

        paint = page.evaluate(
            """() => {
                const map = document.getElementById('viewer').map;
                const id = window.oopMapOverride.layers[0];
                return { opacity: map.getPaintProperty(id, 'circle-opacity'), radius: map.getPaintProperty(id, 'circle-radius') };
            }"""
        )
        if paint["opacity"] != 1 or not isinstance(paint["radius"], list) or paint["radius"][3] != map_override.PICTURES_FROM_ZOOM:
            fail(
                f"O estilo das fotos foi reposto pelo visualizador {version} (opacidade {paint['opacity']!r}).",
                "ver quando o visualizador novo volta a definir o paint das camadas e reaplicar o nosso aí.",
            )

        # The feature must be in the map (queryRenderedFeatures) and drawn as
        # visible orange pixels where the picture is. The pixel check matters:
        # MapLibre returns a circle of radius 0 or opacity 0 as "rendered".
        found = page.evaluate(
            """([id, lon, lat]) => new Promise((resolve) => {
                const map = document.getElementById('viewer').map;
                const look = () => {
                    const features = map.queryRenderedFeatures({ layers: window.oopMapOverride.layers })
                        .filter((f) => f.properties.id === id);
                    const canvas = map.getCanvas();
                    const ratio = canvas.width / (canvas.clientWidth || canvas.width);
                    const at = map.project([lon, lat]);
                    const copy = document.createElement('canvas');
                    copy.width = canvas.width; copy.height = canvas.height;
                    const ctx = copy.getContext('2d');
                    ctx.drawImage(canvas, 0, 0);
                    const r = Math.round(8 * ratio);
                    const px = ctx.getImageData(Math.round(at.x * ratio) - r, Math.round(at.y * ratio) - r, 2 * r + 1, 2 * r + 1).data;
                    let visible = 0;
                    for (let i = 0; i < px.length; i += 4) {
                        // v4 draws orange dots; v5 uses the purple default palette.
                        const orange = px[i] > 200 && px[i + 1] > 70 && px[i + 1] < 160 && px[i + 2] < 90;
                        const purple = px[i] > 60 && px[i] < 130 && px[i + 1] < 80 && px[i + 2] > 110 && px[i + 2] < 180;
                        if (orange || purple) visible += 1;
                    }
                    return { features: features.length, visible };
                };
                let last = null;
                const deadline = Date.now() + 45000;
                const tick = () => {
                    last = look();
                    if ((last.features && last.visible >= 4) || Date.now() > deadline) resolve(last);
                    else { map.triggerRepaint(); setTimeout(tick, 300); }
                };
                tick();
            })""",
            [PICTURE["id"], PICTURE["lon"], PICTURE["lat"]],
        )
        browser.close()
    if not found["features"]:
        fail(
            f"Ao zoom {ZOOM} a foto de teste não chega ao mapa do visualizador {version} (tile 10/{PICTURE['x']}/{PICTURE['y']}).",
            "ver se o visualizador novo filtra as fotos por zoom de outra forma (por exemplo minzoom na camada) e ajustar o script em panoramax/templates/viewer.html.",
        )
    if found["visible"] < 4:
        fail(
            f"Ao zoom {ZOOM} a foto de teste está no mapa mas não se vê ({found['visible']} píxeis da cor da camada onde ela está).",
            "ver o raio, a opacidade e a cor da camada das fotos no visualizador novo e ajustar o PAINT em panoramax/templates/viewer.html.",
        )


def test_viewer_report_button_opens_our_form(base_url):
    """The viewer's Report button must open the olh'o'posto form: the WAF rule
    blocks the viewer's own POST /api/reports (templates/viewer.html)."""
    version = map_override.viewer_version()
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(locale="pt-PT")
        page.route(
            re.compile(r"^http://127\.0\.0\.1:\d+/api/?(\?.*)?$"),
            lambda route: route.fulfill(status=200, content_type="application/json", body=LANDING.replace("{base}", base_url)),
        )
        page.goto(f"{base_url}/viewer")
        try:
            page.wait_for_function("() => window.oopReport && (window.oopReport.hooked || window.oopReport.error)", timeout=60_000)
        except PlaywrightError:
            fail("O script do botão de denúncia do /viewer não correu.", "ver se há erros de JavaScript no /viewer.")
        state = page.evaluate("() => window.oopReport")
        if not state.get("hooked"):
            fail(
                f"O visualizador {version} já não tem `_showReportForm` ({state.get('error')}).",
                "procurar no visualizador novo o que o botão «Report» chama e substituí-lo no script em panoramax/templates/viewer.html.",
            )
        # Call it as the button does, with a picture selected and window.open caught.
        url = page.evaluate(
            """() => {
                const v = document.getElementById('viewer');
                let opened = null;
                window.open = (u) => { opened = u; return null; };
                v._showReportForm.call({ psv: { getPictureMetadata: () => ({ id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }) } });
                return opened;
            }"""
        )
        browser.close()
    assert url == "https://olhaoposto.ocarroeletrico.com/report?alvo=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"


STATIONS = {
    # Active in the NAP: both links, olh'o'posto with the id the API answers.
    "GLP-AMD-00109": {"id": "GLP-AMD-00109", "code": "AMD-00109", "status": "active"},
    # Under construction (OpenStreetMap only): no postos link.
    "OSM-w123": {"id": "OSM-w123", "code": None, "status": "active", "lifecycle": "construction"},
    # Merged into its NAP station: olh'o'posto link to the new id.
    "OSM-w456": {"id": "MOB-LSB-00001", "code": "LSB-00001", "status": "missing_from_nap"},
}


def test_viewer_links_to_olhaoposto_and_postos(base_url):
    """Photos tagged OlhaOPosto|site get buttons to the station on olh'o'posto
    and on postos.ocarroeletrico.com, in the legend's `editors` slot."""
    version = map_override.viewer_version()

    def station(route):
        sid = route.request.url.rsplit("/", 1)[1]
        body = STATIONS.get(sid)
        route.fulfill(
            status=200 if body else 404,
            content_type="application/json",
            headers={"access-control-allow-origin": "*"},
            body=json.dumps(body or {"error": "not found"}),
        )

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1024, "height": 768}, locale="pt-PT")
        page.route(
            re.compile(r"^http://127\.0\.0\.1:\d+/api/?(\?.*)?$"),
            lambda route: route.fulfill(status=200, content_type="application/json", body=LANDING.replace("{base}", base_url)),
        )
        page.route(re.compile(r"^https://olhaoposto\.ocarroeletrico\.com/api/v1/stations/[^/]+$"), station)
        page.goto(f"{base_url}/viewer")
        try:
            page.wait_for_function("() => window.oopLinks && (window.oopLinks.hooked || window.oopLinks.error)", timeout=60_000)
        except PlaywrightError:
            fail("O script dos links para o olh'o'posto e o postos do /viewer não correu.", "ver se há erros de JavaScript no /viewer.")
        state = page.evaluate("() => window.oopLinks")
        if not state.get("hooked"):
            fail(
                f"O visualizador {version} já não tem `viewer.legend` ou `viewer.psv` ({state.get('error')}).",
                "procurar no visualizador novo onde fica a legenda da foto e ajustar o script dos links em panoramax/templates/viewer.html.",
            )
        slot = page.evaluate(
            """() => {
                const box = document.getElementById('viewer').legend.querySelector(':scope > [slot=editors]');
                return box && box.assignedSlot ? box.assignedSlot.name : null;
            }"""
        )
        if slot != "editors":
            fail(
                f"A legenda da foto do visualizador {version} já não tem o slot `editors`, onde ficam o iD, o JOSM e os nossos links.",
                "procurar no visualizador novo onde ficam os botões iD e JOSM e ajustar o script dos links em panoramax/templates/viewer.html.",
            )

        def links(tags):
            meta = {"id": "x", "properties": {"semantics": [{"key": k, "value": v} for k, v in tags]}}
            return page.evaluate("(meta) => window.oopLinks.update(meta)", meta)

        active = links([("OlhaOPosto|author", "Alguém"), ("OlhaOPosto|site", "GLP-AMD-00109")])
        building = links([("OlhaOPosto|site", "OSM-w123")])
        merged = links([("OlhaOPosto|site", "OSM-w456")])
        unknown = links([("OlhaOPosto|site", "XYZ-ABC-00001")])
        untagged = links([("highway", "street_lamp")])
        browser.close()

    oop = "https://olhaoposto.ocarroeletrico.com/postos/"
    assert active == [oop + "GLP-AMD-00109", "https://postos.ocarroeletrico.com/?posto=AMD-00109"]
    assert building == [oop + "OSM-w123"]
    assert merged == [oop + "MOB-LSB-00001"]
    assert unknown == [oop + "XYZ-ABC-00001"]
    assert untagged == []


def test_viewer_hides_camera_and_quality(base_url):
    """The Worker strips EXIF, so the Camera tab is all "?" and the Quality
    score is E for every photo: both are hidden (templates/viewer.html)."""
    version = map_override.viewer_version()
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1024, "height": 768}, locale="en-GB")
        page.route(
            re.compile(r"^http://127\.0\.0\.1:\d+/api/?(\?.*)?$"),
            lambda route: route.fulfill(status=200, content_type="application/json", body=LANDING.replace("{base}", base_url)),
        )
        page.goto(f"{base_url}/viewer")
        try:
            page.wait_for_function(
                "() => window.oopHideTabs && (window.oopHideTabs.hooked || window.oopHideTabs.error)"
                " && document.getElementById('viewer')._t",
                timeout=60_000,
            )
        except PlaywrightError:
            fail("O script que esconde as tabs Câmara e Qualidade do /viewer não correu.", "ver se há erros de JavaScript no /viewer.")
        state = page.evaluate("() => window.oopHideTabs")
        if not state.get("hooked"):
            fail(
                f"O visualizador {version} já não tem `_onCaptureDateClick` ({state.get('error')}).",
                "ver no visualizador novo como a data da foto abre a tab Câmara e ajustar o script das tabs em panoramax/templates/viewer.html.",
            )
        # A metadata panel of its own, with a picture like ours: no EXIF, but a
        # pixel density so the viewer shows the Quality tab.
        tabs = page.evaluate(
            """async () => {
                const v = document.getElementById('viewer');
                const el = document.createElement('pnx-picture-metadata');
                el._parent = v;
                document.body.appendChild(el);
                el._meta = {
                    id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
                    gps: [-8.6, 41.1],
                    horizontalFov: 70,
                    sequence: { id: 'ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee' },
                    caption: { date: new Date(), tz: 'UTC', producer: ['Alguém'] },
                    properties: {
                        'pers:interior_orientation': { sensor_array_dimensions: [1920, 1080] },
                        'panoramax:horizontal_pixel_density': 27,
                    },
                };
                await el.updateComplete;
                const root = el.shadowRoot;
                const shown = (n) => getComputedStyle(n).display !== 'none';
                const tabs = [...root.querySelectorAll('pnx-tabs > h4[slot=title]')];
                const blocks = [...root.querySelectorAll('pnx-tabs > div[slot=content]')][0]
                    .querySelectorAll(':scope > .data-block > h5');
                const t = v._t.pnx;
                return {
                    names: [t.metadata_camera, t.metadata_quality, t.semantics_title],
                    tabs: tabs.map((h) => [h.textContent.trim(), shown(h)]),
                    blocks: [...blocks].map((h) => [h.textContent.trim(), shown(h.parentNode)]),
                    tagsIndex: tabs.findIndex((h) => h.textContent.trim() === t.semantics_title),
                };
            }"""
        )
        browser.close()

    camera, quality, tags = tabs["names"]
    titles = [name for name, _ in tabs["tabs"]]
    if camera not in titles or quality not in titles or tabs["tagsIndex"] != 4:
        fail(
            f"As tabs do visualizador {version} mudaram: {titles}.",
            "ver as tabs do painel de metadados no visualizador novo (Tags tem de continuar no índice 4) e ajustar o script das tabs em panoramax/templates/viewer.html.",
        )
    assert [(name, shown) for name, shown in tabs["tabs"] if not shown] == [(camera, False), (quality, False)]
    assert [tags, True] in tabs["tabs"]
    hidden_blocks = sorted(name for name, shown in tabs["blocks"] if not shown)
    assert hidden_blocks == sorted([camera, quality])
