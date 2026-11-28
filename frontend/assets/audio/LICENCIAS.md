# Audios de los botones

Los tres MP3 de esta carpeta provienen del proyecto **button-sounds** de Josh
Comeau (<https://github.com/joshwcomeau/button-sounds>), directorio
`package/assets`, y se distribuyen bajo licencia MIT.

- `asus-kbd-hard.mp3`
- `guitar-toggle-on.mp3`
- `hi75-knob.mp3`

Cada archivo es un *sprite* con varios pares pulsar/soltar. Formato común:
1000 ms de silencio inicial; el sonido de pulsar empieza en 1000, 2000, 3000…
y dura 190 ms; el de soltar empieza en 1200, 2200, 3200… y dura 790 ms.
Pares incluidos: `asus-kbd-hard` 5, `guitar-toggle-on` 6, `hi75-knob` 8.

`frontend/js/sonidos.js` reproduce esos offsets. Si se sustituye algún MP3 por
otro sonido, hay que actualizar el mapa `SPRITE` de ese archivo (nombre,
archivo y número de pares).

## Licencia MIT

MIT License

Copyright (c) 2026-present Josh Comeau
Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
