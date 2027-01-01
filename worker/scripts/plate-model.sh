#!/bin/sh
# Makes public/models/license_plates_yolov9t_640.tflite, the number plate model
# of public/detect.js and of the Cabo Solto Android app, from the published one.
# Run by hand, only to change the model: sh scripts/plate-model.sh <empty folder>
# Needs uv, curl and shasum. The model and its licence: public/models/README.txt.
#
#  1. cut      its last part (non-maximum suppression) has a size that changes
#              with the photo, which neither runtime takes: detect.js does it
#  2. convert  ONNX to LiteRT (TFLite)
#  3. describe MediaPipe refuses a model that does not say how to scale the
#              pixels (0 to 1)
#  4. shrink   weights from 32 to 8 bits, 7.4 MB to 2.2 MB; it computes, takes
#              and gives floats all the same
# No weight is trained or changed in any other way.
set -eu
SOURCE=https://github.com/ankandrew/open-image-models/releases/download/assets/yolo-v9-t-640-license-plates-end2end.onnx
SOURCE_SHA256=c3c1026ca7d0585dd88084d68182dd897113712fa734ae1557ca70174440c076
OUT=license_plates_yolov9t_640.tflite
cd "$1"
py() { uv run --quiet --no-project --python 3.12 "$@"; }

curl -fsSL -o source.onnx "$SOURCE"
echo "$SOURCE_SHA256  source.onnx" | shasum -a 256 -c -

py --with onnx==1.20.1 python - <<'PY'
import onnx
# 1 x 5 x 8400: for each place it looks at, the centre, width and height of the
# plate, in pixels of its 640 px square, and how sure it is.
onnx.utils.extract_model('source.onnx', 'cut.onnx', ['images'], ['/model/model.22/Concat_5_output_0'])
PY

uvx --quiet --python 3.12 onnx2tf==2.6.9 -i cut.onnx -o converted -n

py --with mediapipe==0.10.21 python - <<'PY'
from mediapipe.tasks.python.metadata.metadata_writers import metadata_writer
with open('converted/cut_float32.tflite', 'rb') as f:
    writer = metadata_writer.MetadataWriter(bytearray(f.read()))
writer.add_general_info(
    'License plates, YOLOv9 tiny, 640 px',
    'yolo-v9-t-640-license-plates by ankandrew (open-image-models), converted for LiteRT. GPL-3.0.')
writer.add_image_input([0.0], [255.0])
writer.add_feature_output('plates', 'Centre x, centre y, width, height and score of 8400 candidates')
with open('described.tflite', 'wb') as f:
    f.write(writer.populate()[0])
PY

py --with litert-quantizer==0.13.0 python - "$OUT" <<'PY'
import sys
from litert_quantizer import quantizer, recipe
q = quantizer.Quantizer('described.tflite')
q.load_quantization_recipe(recipe.dynamic_wi8_afp32())
q.quantize().export_model(sys.argv[1], overwrite=True)
PY
shasum -a 256 "$OUT"
