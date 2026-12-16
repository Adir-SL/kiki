Vendored from `@ffmpeg/ffmpeg@0.12.15` (`dist/esm`), MIT License, https://github.com/ffmpegwasm/ffmpeg.wasm

Only this small wrapper lives here, because its module worker must be same-origin.
The ffmpeg core (`@ffmpeg/core@0.12.10`, ~31 MB wasm) is downloaded from jsDelivr the first time
someone converts a file's audio, then kept in Cache Storage. See `js/convert.js`.
