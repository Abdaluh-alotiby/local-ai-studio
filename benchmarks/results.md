# Benchmark results

Measured on real hardware by `python -m studio.bench`. Every number below is a measurement;
nothing is estimated. VRAM is device-wide (NVML cannot attribute VRAM per process on Windows),
so the idle baseline is listed too. Cold runs unload all models first.

## Environment

- **gpu**: NVIDIA GeForce RTX 5080
- **driver**: 621.14
- **cuda_driver**: 13.5
- **vram_total_mb**: 16303
- **power_limit_w**: 360.0
- **torch**: 2.14.1+cu130 13.0
- **os**: Windows-11-10.0.26300-SP0
- **cpu**: Intel64 Family 6 Model 198 Stepping 2, GenuineIntel
- **ram_total_mb**: 64791

## Results

Start: `unloaded` = every model freed from VRAM before the run (weights may still be in the Windows file cache); `warm` = models already resident. Each run uses a fresh seed.

| Case | Model | Res × frames | Steps | Start | Total s | Generate s | Peak VRAM MB (baseline) | Peak sys RAM MB | ComfyUI RSS MB | Peak W | Max °C | Output |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| zimage-balanced | z-image-turbo | 1024×1024 | 8 | unloaded | 30.03 | 8.99 | 15927 (2727) | 30766 | 2481 | 331.7 | 71 | benchmarks/samples/zimage-balanced-cold.png |
| zimage-balanced | z-image-turbo | 1024×1024 | 8 | unloaded | 7.52 | 5.71 | 15934 (2809) | 30705 | 2500 | 327.3 | 67 | benchmarks/samples/zimage-balanced-cold.png |
| zimage-draft | z-image-turbo | 768×768 | 6 | unloaded | 4.93 | 3.2 | 15860 (2795) | 33114 | 2487 | 321.9 | 67 | benchmarks/samples/zimage-draft-cold.png |
| zimage-high | z-image-turbo | 1280×1280 | 10 | unloaded | 13.3 | 11.04 | 15630 (2809) | 33876 | 3283 | 320.3 | 68 | benchmarks/samples/zimage-high-cold.png |
| zimage-ultra | z-image-turbo | 1536×1536 | 12 | unloaded | 22.34 | 19.76 | 15405 (2835) | 34983 | 4444 | 334.5 | 72 | benchmarks/samples/zimage-ultra-cold.png |
| zimage-i2i | z-image-turbo | 1024×1024 | 8 | unloaded | 8.06 | 5.67 | 15775 (2830) | 32991 | 2708 | 331.3 | 70 | benchmarks/samples/zimage-i2i-cold.png |
| zimage-balanced | z-image-turbo | 1024×1024 | 8 | warm | 7.96 | 6.0 | 15843 (12765) | 33534 | 2918 | 302.3 | 62 | benchmarks/samples/zimage-balanced.png |
| zimage-draft | z-image-turbo | 768×768 | 6 | warm | 2.59 | 2.15 | 15619 (12951) | 33453 | 2902 | 315.0 | 63 | benchmarks/samples/zimage-draft.png |
| zimage-high | z-image-turbo | 1280×1280 | 10 | warm | 11.26 | 10.19 | 15472 (14307) | 33775 | 3540 | 316.7 | 66 | benchmarks/samples/zimage-high.png |
| zimage-ultra | z-image-turbo | 1536×1536 | 12 | warm | 20.26 | 18.96 | 15337 (11231) | 34568 | 4424 | 332.4 | 71 | benchmarks/samples/zimage-ultra.png |
| zimage-i2i | z-image-turbo | 1024×1024 | 8 | warm | 11.45 | 9.45 | 15784 (9330) | 34698 | 4433 | 295.7 | 69 | benchmarks/samples/zimage-i2i.png |
| wan5b-i2v-draft | wan2.2-ti2v-5b | 832×480×49 | 12 | unloaded | 42.51 | 24.53 | 15548 (1612) | 25349 | 3647 | 361.3 | 67 | benchmarks/samples/wan5b-i2v-draft-cold.mp4 |
| wan5b-i2v-balanced | wan2.2-ti2v-5b | 1280×704×73 | 20 | unloaded | 132.34 | 111.79 | 14325 (1684) | 31604 | 8174 | 361.4 | 78 | benchmarks/samples/wan5b-i2v-balanced-cold.mp4 |
| wan5b-i2v-balanced | wan2.2-ti2v-5b | 1280×704×73 | 20 | warm | 129.38 | 111.4 | 13993 (1669) | 31291 | 8066 | 359.0 | 80 | benchmarks/samples/wan5b-i2v-balanced.mp4 |
| wan5b-i2v-draft | wan2.2-ti2v-5b | 832×480×49 | 12 | unloaded | 23.9 | 15.88 | 15872 (1674) | 26840 | 4215 | 361.0 | 79 | benchmarks/samples/wan5b-i2v-draft-cold.mp4 |
| wan5b-i2v-draft | wan2.2-ti2v-5b | 832×480×49 | 12 | warm | 21.32 | 15.44 | 15865 (8976) | 26822 | 3301 | 362.0 | 79 | benchmarks/samples/wan5b-i2v-draft.mp4 |
| wan14b-i2v-draft | wan2.2-i2v-14b | 640×368×49 | 4 | unloaded | 28.59 | 20.17 | 15803 (2480) | 33979 | 9587 | 325.2 | 69 | benchmarks/samples/wan14b-i2v-draft-cold.mp4 |
| wan14b-i2v-balanced | wan2.2-i2v-14b | 832×480×81 | 4 | unloaded | 68.37 | 54.75 | 13895 (2483) | 46282 | 18228 | 322.3 | 74 | benchmarks/samples/wan14b-i2v-balanced-cold.mp4 |
| ltx25-t2v-draft | ltx-2.5 | 768×448×73 |  | unloaded | 52.59 | 11.24 | 15971 (2225) | 52371 | 22166 | 288.0 | 63 | benchmarks/samples/ltx25-t2v-draft-cold.mp4 |
| ltx25-t2v-balanced | ltx-2.5 | 1280×704×121 |  | unloaded | 60.5 | 15.35 | 16025 (2049) | 51798 | 22283 | 334.0 | 68 | benchmarks/samples/ltx25-t2v-balanced-cold.mp4 |
| ltx25-i2v-balanced | ltx-2.5 | 1280×704×121 |  | unloaded | 65.93 | 16.3 | 15980 (2033) | 51136 | 21462 | 332.3 | 70 | benchmarks/samples/ltx25-i2v-balanced-cold.mp4 |
| ltx25hq-t2v-balanced | ltx-2.5-hq | 1280×704×121 | 30 | unloaded | 81.63 | 37.09 | 16020 (2051) | 51734 | 22195 | 353.9 | 75 | benchmarks/samples/ltx25hq-t2v-balanced-cold.mp4 |
| ltx25hq-i2v-balanced | ltx-2.5-hq | 1280×704×121 | 30 | unloaded | 87.6 | 41.36 | 16044 (2044) | 51173 | 21132 | 350.6 | 75 | benchmarks/samples/ltx25hq-i2v-balanced-cold.mp4 |
| qwen21-balanced | qwen-image-2.1 | 1328×1328 | 25 | unloaded | 20.56 | 16.19 | 15875 (2836) | 30451 | 3550 | 346.9 | 71 | benchmarks/samples/qwen21-balanced-cold.png |
| qwen21-balanced | qwen-image-2.1 | 1328×1328 | 25 | warm | 16.08 | 14.85 | 15625 (13476) | 30460 | 3236 | 348.4 | 72 | benchmarks/samples/qwen21-balanced.png |
| ming-balanced | ming-image-0.2 | 1536×1536 | 12 | unloaded | 19.45 | 6.94 | 15635 (2664) | 36053 | 8790 | 360.1 | 71 | benchmarks/samples/ming-balanced-cold.png |
| ming-balanced | ming-image-0.2 | 1536×1536 | 12 | warm | 8.55 | 7.0 | 15775 (12690) | 36133 | 8790 | 360.6 | 72 | benchmarks/samples/ming-balanced.png |
| h3img-balanced | minimax-h3-image | 1536×1536 | 6 | unloaded | 16.99 | 8.58 | 15829 (2681) | 43061 | 15177 | 361.3 | 69 | benchmarks/samples/h3img-balanced-cold.png |
| h3img-balanced | minimax-h3-image | 1536×1536 | 6 | warm | 3.67 | 2.6 | 15750 (15646) | 43678 | 15472 | 361.0 | 69 | benchmarks/samples/h3img-balanced.png |
| ming-high | ming-image-0.2 | 2048×2048 | 12 | unloaded | 24.78 | 14.26 | 15727 (2640) | 36937 | 9695 | 362.5 | 73 | benchmarks/samples/ming-high-cold.png |
| h3img-high | minimax-h3-image | 2048×2048 | 6 | unloaded | 16.02 | 8.97 | 15844 (2815) | 43712 | 15309 | 363.7 | 69 | benchmarks/samples/h3img-high-cold.png |
| qwen21-text | qwen-image-2.1 | 1328×1328 | 25 | unloaded | 20.73 | 16.42 | 15865 (2551) | 31745 | 4056 | 348.2 | 72 | benchmarks/samples/qwen21-text-cold.png |
| ming-text | ming-image-0.2 | 1536×1536 | 12 | unloaded | 16.75 | 6.99 | 15611 (2621) | 37232 | 9640 | 360.3 | 71 | benchmarks/samples/ming-text-cold.png |
| h3img-text | minimax-h3-image | 1536×1536 | 6 | unloaded | 14.28 | 7.54 | 15782 (2626) | 42933 | 15021 | 363.8 | 68 | benchmarks/samples/h3img-text-cold.png |

Full per-stage timings and telemetry are in `results.json`.
