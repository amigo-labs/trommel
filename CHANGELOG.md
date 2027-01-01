# Changelog

## [0.2.1](https://github.com/amigo-labs/trommel/compare/v0.2.0...v0.2.1) (2027-01-01)


### Bug Fixes

* **agent:** leave no file behind when a voice or an edit is refused ([d07acd0](https://github.com/amigo-labs/trommel/commit/d07acd016cbe3e56f811d2542252895fd2af5096))
* **build:** point nested dynamic patterns at their module ([ebdc1c0](https://github.com/amigo-labs/trommel/commit/ebdc1c024bb25b212f29a829ec686b449e920a86))
* **desktop:** save and load files whose names are not plain ASCII ([dbb5a12](https://github.com/amigo-labs/trommel/commit/dbb5a12aa29ce9b5a9fb1f6e480584b4cfd78723))
* **editor:** never overwrite an existing sample when importing ([e81d0d3](https://github.com/amigo-labs/trommel/commit/e81d0d3cbc63a4ca048b68105b9fe0b8adb3b0ea))
* **runtime:** import `note` in new patterns with melodic tracks ([740b009](https://github.com/amigo-labs/trommel/commit/740b009f600de95ce6d507cdd6d6e1ec0950c150))
* **runtime:** keep re-struck notes and notes just before the bar line in MIDI import ([11061d4](https://github.com/amigo-labs/trommel/commit/11061d4ab71475611d9d358aa9a21d531490d0be))

## [0.2.0](https://github.com/amigo-labs/trommel/compare/v0.1.0...v0.2.0) (2026-12-06)


### Features

* add a static pattern and trommel.config.ts to the demo project ([4bf6d2d](https://github.com/amigo-labs/trommel/commit/4bf6d2db41ab188d5421d34cb71dbeed84e50c7e))
* add a Strudel pattern to the demo project ([6686716](https://github.com/amigo-labs/trommel/commit/6686716c7b1e09c5096132326ea704c22ab95505))
* add demo.trommel example project ([92d3de5](https://github.com/amigo-labs/trommel/commit/92d3de5e1f6d31fc781b73397fa6694232d9506e))
* **audio-core:** ADSR envelopes and LFOs ([69a9ea2](https://github.com/amigo-labs/trommel/commit/69a9ea29b62d98275b90d99b72feda8d52a3c8b8))
* **audio-core:** beat, onset, loop-point and silence analysis ([842934b](https://github.com/amigo-labs/trommel/commit/842934b94a5935cbd065dfa39c92232ebd94be04))
* **audio-core:** distortion, delay, reverb, chorus, bitcrusher, EQ3, compressor and limiter ([0bda850](https://github.com/amigo-labs/trommel/commit/0bda850af02604af52566489939539f16d1849f8))
* **audio-core:** expose decode_audio in the wasm bindings ([3fbf622](https://github.com/amigo-labs/trommel/commit/3fbf622232bfc26dcde99f147b2b0a3d5e3e177e))
* **audio-core:** full voice chain with modulation, filter, FX and param bindings ([51a5101](https://github.com/amigo-labs/trommel/commit/51a51017d7cace35bf99942436408e0bd10dd657))
* **audio-core:** Hermite and windowed-sinc resampling ([cb5c284](https://github.com/amigo-labs/trommel/commit/cb5c28465b132e0d2568b74c917b2297735bbd7f))
* **audio-core:** level and band-energy analysis ([d924a80](https://github.com/amigo-labs/trommel/commit/d924a800a909ba4549b4c8a48c08be6c87c19c55))
* **audio-core:** mixer busses, post-fader sends and track/bus/master FX ([a0cbd7f](https://github.com/amigo-labs/trommel/commit/a0cbd7fbd7c2f99902646f17664d83b35809e3f6))
* **audio-core:** sample decoding, WAV encoding and sample player ([6e1f0b2](https://github.com/amigo-labs/trommel/commit/6e1f0b226ab998167b3615d830fb6d0330287160))
* **audio-core:** spectrogram, filter response and FX bypass slots ([5a41151](https://github.com/amigo-labs/trommel/commit/5a411515b577219e34fd3f39cac4fb361f7f6af3))
* **audio-core:** state-variable filter with drive ([f51aac4](https://github.com/amigo-labs/trommel/commit/f51aac46ef8d228db9be6cfeb786e27154d5652b))
* **audio-core:** tempo, interpolation and mixer config in the wasm API ([f800e20](https://github.com/amigo-labs/trommel/commit/f800e202f262f673743e167e1528133ac23bf5a7))
* **audio-core:** voice manager, mixer, engine and render paths ([518b55a](https://github.com/amigo-labs/trommel/commit/518b55aca66d3d00ccb4b401e9f86d0e384ad4f6))
* **audio-core:** wasm-bindgen bindings for the AudioWorklet ([fc9e7ea](https://github.com/amigo-labs/trommel/commit/fc9e7eaddafe85e26cf981d82f846ba65278a0ee))
* **build:** amigo-trommel-build CLI with swc_core, rquickjs and pre-rendering ([b92267e](https://github.com/amigo-labs/trommel/commit/b92267eb518c8077ad0f75a7108732feaafad53d))
* **build:** project marker project.trommel and `amigo-trommel-build init` ([9ad904c](https://github.com/amigo-labs/trommel/commit/9ad904c598cae0830cd967427697d820c7ab6eef))
* **desktop:** live MCP endpoint, native menu, recent projects, single instance, updater ([debadb6](https://github.com/amigo-labs/trommel/commit/debadb6bce7ac93a8093065c5cf69d34112ed3c4))
* **desktop:** native audio in the editor via IpcAudioEngine ([c510e5f](https://github.com/amigo-labs/trommel/commit/c510e5fd9da95c4744d16b0f79d6ff99c4a192ab))
* **desktop:** native MIDI in/out via midir ([effcf8c](https://github.com/amigo-labs/trommel/commit/effcf8ced2dcc7f37e5bbc7d78ed70ba0f17f769))
* **desktop:** open projects via project.trommel (file association, double click) ([dbfbf2f](https://github.com/amigo-labs/trommel/commit/dbfbf2fa748bc4c196be8cdf6eb7a0d228f0cf38))
* **desktop:** Tauri v2 shell with confined native project access; PWA service worker ([bed9a50](https://github.com/amigo-labs/trommel/commit/bed9a5040cd3e4d44169c9d3b849a0eba7900f19))
* **editor:** auto-analysis markers, loop suggestions, auto-trim and slice tools ([cfe602b](https://github.com/amigo-labs/trommel/commit/cfe602beccf8711e6bc6b0263b688b4958c5ad5d))
* **editor:** derive step grids from Strudel code and generate compact code ([56639ac](https://github.com/amigo-labs/trommel/commit/56639ac584f76be15850f7585be88ea1625aee87))
* **editor:** full Voice-Modus with sample view, modulation, filter, FX and parameters ([df590fb](https://github.com/amigo-labs/trommel/commit/df590fbb77b76cf51164cbd1719f28fed38f532e))
* **editor:** generate voice code and rewrite defineVoice calls in place ([cc87015](https://github.com/amigo-labs/trommel/commit/cc870152b33b74eddd2a8fcc713449b75280f6d6))
* **editor:** MIDI in/out, MIDI export and import with voice assignment ([4223679](https://github.com/amigo-labs/trommel/commit/42236795aad388d2037301148eba3504e76b7344))
* **editor:** minimal Voice-Modus with sample import and trigger ([e0ccfc8](https://github.com/amigo-labs/trommel/commit/e0ccfc888c75043d8e3e4347327c84ef43a2109e))
* **editor:** Pattern-Modus with grid, CodeMirror code view, mixer and playback ([ba8d2ec](https://github.com/amigo-labs/trommel/commit/ba8d2ece8e8633e9b4c187f14b9e88f73bce0c51))
* **editor:** targeted edits of pattern files (tracks, options, mixer) ([5e15d05](https://github.com/amigo-labs/trommel/commit/5e15d059ac428178bbb55949461db1956982693c))
* implement amigo-trommel Phase 1 ([f716e5a](https://github.com/amigo-labs/trommel/commit/f716e5a9a4c11a6018d8cbf35b2bc3c37e04f6cb))
* MCP server for agents and native desktop app ([f2309dc](https://github.com/amigo-labs/trommel/commit/f2309dc8c699f2a268414686c6c71d51072cd0cf))
* **mcp:** trommel-agent tool layer and trommel-mcp stdio server ([a22011a](https://github.com/amigo-labs/trommel/commit/a22011a129a73a4b1504248177fbbdc3d3f58489))
* **native-audio:** cpal output with lock-free control queue ([618ca3b](https://github.com/amigo-labs/trommel/commit/618ca3bc07457b84e9dc5a8880c9b17011f60e93))
* **player:** load and play .trommel bundles with static and dynamic patterns ([78acaf6](https://github.com/amigo-labs/trommel/commit/78acaf653834695ccb81d81408d314e4dac35e8a))
* project.trommel marker and file association ([ff302a9](https://github.com/amigo-labs/trommel/commit/ff302a900b39c820f9f3142d5411a23349825e83))
* **runtime:** audio analysis API with Web Worker client and WAV encoding ([c486d44](https://github.com/amigo-labs/trommel/commit/c486d4441fc944b589e2a0c45c62c19b2c76c771))
* **runtime:** AudioWorklet web engine, native QuickJS bridge and createAudioEngine ([7524ed2](https://github.com/amigo-labs/trommel/commit/7524ed2d4d0348c30f283566833732941c90dca5))
* **runtime:** FX bypass slots, computeSpectrogram and filterResponse ([3de6bed](https://github.com/amigo-labs/trommel/commit/3de6bed46c654f7e9d425c1bdff0265c87e805e8))
* **runtime:** main-thread decodeAudio and side-effect markers for the worklet ([73d8a0c](https://github.com/amigo-labs/trommel/commit/73d8a0cb517d0377ee805a15c949b8d8ea86e166))
* **runtime:** MIDI files, GM drums, pattern export/import and Web MIDI devices ([0f767ab](https://github.com/amigo-labs/trommel/commit/0f767abc6b9e77ea135a7a893bc94de54a343a29))
* **runtime:** mixer config, compressor/limiter builders, tempo and interpolation ([60f697b](https://github.com/amigo-labs/trommel/commit/60f697bb13a7eb8274975266c476c486002363f7))
* **runtime:** QuickJS-safe @amigo/trommel/core entry and bundle script ([e634350](https://github.com/amigo-labs/trommel/commit/e6343503b3a7d0adaea015318063cf9209da01a0))
* **runtime:** QuickJS-safe MIDI (no TextEncoder) in the core bundle ([2755b45](https://github.com/amigo-labs/trommel/commit/2755b455e6c728570d61ba095702349cb2aa38e1))
* **runtime:** Strudel integration with definePattern, voice output target and lookahead player ([e3809af](https://github.com/amigo-labs/trommel/commit/e3809af12dbc0e6381113f9ae986c87bd6016cd5))
* **runtime:** voice types, defineVoice and source/modulation/filter/fx builders ([ae4f2ab](https://github.com/amigo-labs/trommel/commit/ae4f2ab89e6a4c39949c072bd43a4cd2a88818bb))


### Bug Fixes

* **audio-core:** keep Distortion::shape test-only and format the benchmark ([8cec437](https://github.com/amigo-labs/trommel/commit/8cec4371bc108a860a2255c85f099274de10159d))
* **audio-core:** pin Rust 1.100.0 and satisfy its clippy lints ([1bce861](https://github.com/amigo-labs/trommel/commit/1bce861f9209c5c130cd1f2660f8cae65ece08fc))
* **audio-core:** pitched loops ended early; add realtime benchmarks ([ab75555](https://github.com/amigo-labs/trommel/commit/ab755553ac6fe76194cf6fe8958419170a628853))
* **build:** refuse project modules whose symlinks lead outside the project ([99c02a4](https://github.com/amigo-labs/trommel/commit/99c02a4193727614a7c76ba16b7e975f978592e1))
* exclude the generated QuickJS runtime bundle from linting ([30b3999](https://github.com/amigo-labs/trommel/commit/30b39997d641d740b3512526b7d076d471e9ee49))
* **mcp:** refuse unknown voice fields instead of dropping them ([8eff82b](https://github.com/amigo-labs/trommel/commit/8eff82bc0edaaca0a2ffb8d446be2999be8b32e9))
