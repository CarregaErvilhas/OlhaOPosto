blaze_face_short_range.tflite: MediaPipe Face Detector (BlazeFace, short
range, float16, version 1), by Google, under the Apache License 2.0
(https://www.apache.org/licenses/LICENSE-2.0). Model card:
https://storage.googleapis.com/mediapipe-assets/MediaPipe%20BlazeFace%20Model%20Card%20(Short%20Range).pdf
Downloaded from
https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite
SHA-256 b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f
The upload page (public/detect.js) runs it in the browser to suggest faces to blur.

license_plates_yolov9t_640.tflite: finds number plates. Under the GNU General
Public License, version 3 (GPL-3.0.txt, in this folder). Only this file: the
code that reads it is a separate work, under the MIT licence of this project.
Author: ankandrew, yolo-v9-t-640-license-plates of open-image-models
(https://github.com/ankandrew/open-image-models).
The author gives the model under the MIT licence. It was trained with
https://github.com/ankandrew/yolov9, which comes from
https://github.com/WongKinYiu/yolov9, under GPL-3.0. Whether that reaches the
weights is not settled, so here they are treated as GPL-3.0. No warranty.
Made from
https://github.com/ankandrew/open-image-models/releases/download/assets/yolo-v9-t-640-license-plates-end2end.onnx
SHA-256 c3c1026ca7d0585dd88084d68182dd897113712fa734ae1557ca70174440c076
Changed: without its last step (non-maximum suppression), converted from ONNX
to LiteRT (TFLite), described for MediaPipe, and with 8-bit weights. Not
trained further. The script that does it, and makes this very file again:
https://github.com/CarregaErvilhas/OlhaOPosto/blob/main/worker/scripts/plate-model.sh
SHA-256 of this file 38f107ac5dd234147132c43b3b1a24a78fa4aaebebf296852f7323489441112f
The author's file to train further from (PyTorch), which this one does not use:
https://github.com/ankandrew/open-image-models/releases/download/assets/yolo-v9-t-640-license-plates.pt
The upload page, the page that blurs a published photo (public/detect.js) and
the Cabo Solto app for Android run it on the device to suggest plates to blur.
