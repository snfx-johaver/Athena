# Third-Party Notices

## Calendar Card Pro

The Frost calendar widget embeds a locally adapted Calendar Card Pro 6.1.1 renderer.
Athena adaptations apply the site's minimum font size, remove the promotional
startup banner and use a neutral calendar diagnostic prefix. Event-read logging
preserves the original error message and stack, except expected AbortError
view-teardown cancellations; the renderer and its
dependencies are served locally.

- Source: https://github.com/alexpfau/calendar-card-pro
- License: MIT
- License and upstream notices: `public/vendor/calendar-card-pro/LICENSE` and `NOTICE`.
- Included Lit and Home Assistant licenses: `LICENSE.lit` (BSD 3-Clause) and
  `LICENSE.home-assistant` (Apache License 2.0), in the same directory.

## Unicode CLDR

Calendar timezone conversion uses the CLDR 48 Windows-to-IANA timezone mappings.

- Source: https://github.com/unicode-org/cldr
- Files: `public/vendor/cldr/windowsZones.json`
- License: Unicode License v3, preserved in `public/vendor/cldr/LICENSE`.

## HLS.js

The UniFi camera widget serves the unmodified HLS.js 1.7.4 browser player from
the installed dependency, including its embedded license notice.

- Source: https://github.com/video-dev/hls.js
- License: Apache License 2.0
- Copyright (c) 2017 Dailymotion (http://www.dailymotion.com)
- MP4 generator and Exp-Golomb implementations derive from video.js HLS:
  Copyright (c) 2013-2015 Brightcove, also Apache License 2.0.
- License text: http://www.apache.org/licenses/LICENSE-2.0
- The dependency's complete notices are preserved in `node_modules/hls.js/LICENSE`.

## Ace Editor

The Code experience lazy-loads unmodified Ace 1.45.2 browser assets from the
pinned `ace-builds` dependency.

- Source: https://github.com/ajaxorg/ace
- License: BSD 3-Clause
- The complete license is preserved in `node_modules/ace-builds/LICENSE`.

## LinkedIn Post Formatter

SNFX includes a small browser/server adapter based on Unicode export logic from Mark Russinovich's LinkedIn Post Formatter.

- Source: https://github.com/markrussinovich/LinkedIn-Formatter
- License: MIT

```text
MIT License

Copyright (c) 2026 Mark Russinovich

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

## openWakeWord Feature Models

The wake word detector runs two pre-trained ONNX graphs from openWakeWord as
its feature front end, unmodified. `melspectrogram.onnx` turns raw audio into
a mel spectrogram and `embedding_model.onnx` turns that into the embeddings the
custom "Frost" classifier is trained against. Only the classifier
(`frost.onnx`) is ours.

- Files: `public/models/wakeword/melspectrogram.onnx`, `public/models/wakeword/embedding_model.onnx`
- Source: https://github.com/dscripka/openWakeWord
- License: Apache License 2.0

```text
Copyright 2023 David Scripka

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```