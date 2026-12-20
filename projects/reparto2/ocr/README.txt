Lector de texto (OCR) para «Escanear cartas». Funciona dentro del propio móvil: las imágenes y las
direcciones no se envían a ningún servidor.

Origen (descargado de registry.npmjs.org el 2026-12-20), sin modificar:
- tesseract.min.js, worker.min.js          tesseract.js 7.0.0 (Apache-2.0)        LICENSE-tesseract.js.txt
  (incluyen regenerator-runtime MIT, buffer MIT, ieee754 BSD-3, zlib.js MIT: ver *.LICENSE.txt)
- core/tesseract-core-*-lstm.wasm.js       tesseract.js-core 7.0.0 (Apache-2.0)   LICENSE-tesseract.js-core.txt
  Sólo las versiones LSTM; el lector elige la que puede usar el móvil (relaxed SIMD, SIMD o básica).
- lang/spa.traineddata.gz                  @tesseract.js-data/spa 1.0.0, carpeta 4.0.0_best_int
  (modelo de castellano de tessdata_best, Apache-2.0; paquete npm MIT).

Se descarga la primera vez que se usa la cámara (unos 4 MB) y queda guardado en el móvil.
