# Third-party notices

This package is MIT-licensed (see `LICENSE`). Two third-party projects are **bundled into
`pet/page/pet.js`**, so their notices must travel with it:

| Project | Source | License | What is bundled |
|---|---|---|---|
| [Mesh Avatar Studio](https://github.com/shinshin86/mesh-avatar-studio) — `mesh-avatar` runtime 0.9.0 | github.com/shinshin86/mesh-avatar-studio | MIT (© 2026 Yuki Shindo) | The WebGL avatar runtime that draws the pet, compiled into `pet/page/pet.js` |
| [fflate](https://github.com/101arrowz/fflate) ^0.8.3 | github.com/101arrowz/fflate | MIT (© 2026 Arjun Barrett) | ZIP reader used by the runtime to open `.mavatar` archives |

The following are **not redistributed** by this package. The plugin uses the copies that already
exist on the user's machine (DSH runtime, system Python, or packages the plugin launches), and
they are listed here so that a deployment can check license obligations:

| Project | Source | License | Used for |
|---|---|---|---|
| Electron | github.com/electron/electron | MIT (Chromium: BSD-3-Clause, Node.js: MIT, ffmpeg: LGPL) | The transparent desktop window. DSH usually ships it at `%USERPROFILE%\.dsh\electron\electron.exe`; `scripts/get-electron.ps1` can download it. When redistributing an Electron build, include `LICENSE.electron.txt` and `LICENSES.chromium.html` from the Electron distribution. |
| Node.js | github.com/nodejs/node | MIT | Runs `tools/pack-avatar.mjs` and the build helpers |
| Python | python.org | PSF-2.0 | `pet/auto_rig.py`, `pet/prepare_source.py`, `mesh-avatar-studio/tools/build-layers.py` |
| NumPy | github.com/numpy/numpy | BSD-3-Clause | Eye/mouth measurement and layer generation |
| Pillow | github.com/python-pillow/Pillow | MIT-CMU (HPND) | PNG reading and writing |
| OpenCV (`opencv-python-headless` 5.1.0.95) | github.com/opencv/opencv-python | Apache-2.0 | Background removal and layer generation. The wheel ships `LICENSE.txt` and `LICENSE-3RD-PARTY.txt`. |
| React | github.com/facebook/react | MIT | The sidebar panel UI; supplied by DSH, not bundled here |
| MediaPipe (`@mediapipe/tasks-vision` 0.10.21 and its `.task` models) | MediaPipe, Google | Apache-2.0 | Face/body tracking in the Mesh Avatar Studio editor only; not used by the desktop pet |

The `sakura` avatar and the plugin icon in this repository are original artwork for this project.
The Miko sample avatar (`samples/miko-qipao` in Mesh Avatar Studio) is **not** part of this
repository; it has its own terms in that repository and must not be redistributed as an asset
collection.

## Bundled license texts

### Mesh Avatar Studio

```
MIT License

Copyright (c) 2026 Yuki Shindo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### fflate

```
MIT License

Copyright (c) 2026 Arjun Barrett

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
