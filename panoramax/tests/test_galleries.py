"""Drift tests for the galleries: what the olh'o'posto Worker
(worker/src/galleries.ts) and the migration script (worker/scripts/galleries.ts)
expect from Panoramax.

Every photo of a station, and every photo of a location, goes into one upload
set, so it becomes one sequence the viewer steps through. A geovisio upgrade
that changes any of this would quietly split the galleries again, leave a
picture public before its approval, or lose a picture's files. Each failure
says which assumption broke and what to do. Background in
Docs/arquitetura.md, secção «Galerias no Panoramax».
"""

import ast
import inspect
import textwrap

import geovisio.config_app as pnx_config
import geovisio.utils.pictures as pnx_pictures
import geovisio.utils.upload_set as pnx_upload_set
import geovisio.web.items as pnx_items
import geovisio.web.jobs as pnx_jobs
import geovisio.web.upload_set as pnx_web_upload_set
import geovisio.workers.runner_pictures as pnx_runner
from geopic_tag_reader import sequence as pnx_sequence

DOC = "Docs/arquitetura.md, secção «Galerias no Panoramax»"


def source(fn):
    return inspect.getsource(fn)


def body_names(fn):
    """The names a function's body uses, without its docstring or decorators."""
    tree = ast.parse(textwrap.dedent(source(fn)))
    func = tree.body[0]
    return {n.id for stmt in func.body for n in ast.walk(stmt) if isinstance(n, ast.Name)}


def test_a_dispatch_reuses_the_sequence():
    # Each approval adds a file to the gallery's set and completes it again:
    # the dispatch must keep the sequence it made the first time.
    s = source(pnx_upload_set.dispatch)
    assert "existing_sequence" in s and "sequences_to_delete" in s, (
        "O dispatch de um upload set deixou de reaproveitar a sequência que já tinha: cada aprovação "
        "faria uma sequência nova e as galerias partiam-se. Ver o changelog e mudar o "
        f"worker/src/galleries.ts. Mais em {DOC}."
    )
    assert "un_complete_upload_set" in source(pnx_web_upload_set.handle_completion), (
        "Juntar um ficheiro a um upload set já completo deixou de o reabrir: a foto aprovada não "
        f"entraria na galeria. Ver como o geovisio quer agora acrescentar fotos. Mais em {DOC}."
    )


def test_gallery_set_options():
    fields = pnx_web_upload_set.UploadSetCreationParameter.model_fields
    missing = {"no_split", "no_deduplication", "sort_method", "visibility"} - set(fields)
    assert not missing, f"O POST /api/upload_sets já não aceita {sorted(missing)}. Mais em {DOC}."
    assert pnx_sequence.SortMethod("filename-asc"), f"Já não há a ordenação filename-asc. Mais em {DOC}."
    fields = pnx_web_upload_set.AddFileToUploadSetParameter.model_fields
    missing = {
        "override_latitude", "override_longitude", "override_capture_time", "semantics", "isBlurred", "picture_id",
    } - set(fields)
    assert not missing, (
        f"O envio de um ficheiro já não aceita {sorted(missing)}. O picture_id é o que deixa o "
        f"worker/scripts/galleries.ts manter os ids das fotos já no OpenStreetMap. Mais em {DOC}."
    )


def test_the_same_file_in_the_same_set_names_its_picture():
    # An approval tried again after a failure halfway finds its picture.
    assert '"existing_item"' in source(pnx_web_upload_set.addFilesToUploadSet), (
        "O 409 de um ficheiro repetido no mesmo upload set já não diz qual é a foto (existing_item). "
        f"O addPicture do worker/src/galleries.ts conta com isso. Mais em {DOC}."
    )


def test_the_same_file_in_another_set_is_refused():
    # A pending photo moved to another gallery after a failed approval left
    # its picture behind: the approval there clears the old gallery first,
    # because the same file in a second set is refused (worker/src/moderation.ts).
    assert pnx_config.DefaultConfig.API_ACCEPT_DUPLICATE is False, (
        "O Panoramax passou a aceitar o mesmo ficheiro em dois upload sets por omissão: uma foto movida "
        f"pode ficar com duas cópias públicas. Ver o leftoversGone do worker/src/galleries.ts. Mais em {DOC}."
    )
    s = source(pnx_web_upload_set.addFilesToUploadSet)
    assert 'API_ACCEPT_DUPLICATE"] is False' in s and "file_duplicate" in s, (
        "O envio de um ficheiro já enviado noutro upload set deixou de dar 409. O approvePhoto trata esse 409 "
        f"como 'duplicate'; ver se ainda é assim. Mais em {DOC}."
    )


def test_item_routes_read_only_the_picture_id():
    # Right after an approval the picture is in no sequence yet; the Worker
    # then deletes it under a placeholder sequence id.
    for fn in (pnx_items.deleteCollectionItem, pnx_items.patchCollectionItem):
        assert "collectionId" not in body_names(fn), (
            f"O {fn.__name__} passou a usar o id da sequência. O deletePicture do worker/src/galleries.ts "
            f"usa um id fixo quando a foto ainda não tem sequência: passar o verdadeiro. Mais em {DOC}."
        )


def test_a_picture_without_visibility_is_its_sequences():
    assert "COALESCE(p.visibility, s.visibility)" in source(pnx_pictures.checkPictureStatus), (
        "A visibilidade de uma foto sem visibilidade própria deixou de ser a da sequência: as fotos "
        f"das galerias podem não ficar públicas. Mais em {DOC}."
    )


def test_deleted_files_go_by_picture_id_and_the_jobs_can_be_watched():
    # Why worker/scripts/galleries.ts waits before sending a picture again
    # with its old id: the files go in a background job keyed by that id.
    assert "removeAllFiles(pic.id)" in source(pnx_runner._delete_picture), (
        "O job que apaga os ficheiros de uma foto mudou. Ver se a espera do waitForDeletes "
        f"(worker/scripts/lib/galleries.ts) ainda faz falta. Mais em {DOC}."
    )
    assert hasattr(pnx_jobs, "jobsStats") and {"task", "nb_jobs"} <= set(pnx_jobs.JobsGroup.model_fields), (
        "O /api/jobs/stats mudou: o waitForDeletes (worker/scripts/lib/galleries.ts) lê nele os jobs "
        f"'delete' por fazer. Mais em {DOC}."
    )
    assert "'delete'" in source(pnx_upload_set.dispatch), f"A tarefa de apagar já não se chama 'delete'. Mais em {DOC}."
    # Deleting the old one-photo set must not take the picture sent again,
    # under the same id, into a gallery.
    assert "DELETE FROM upload_sets WHERE id" in source(pnx_upload_set.delete), (
        "Apagar um upload set deixou de apagar só as fotos ligadas a ele por upload_set_id. Ver se "
        f"o worker/scripts/galleries.ts ainda pode apagar o set antigo depois de reenviar a foto. Mais em {DOC}."
    )
