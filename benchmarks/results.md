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

Full per-stage timings and telemetry are in `results.json`.
