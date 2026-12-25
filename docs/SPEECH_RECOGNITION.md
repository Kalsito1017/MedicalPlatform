# Speech recognition and voice scheduling

**Status:** implemented local path (browser → FastAPI → FFmpeg → private
whisper.cpp), with no claim of production readiness. The automated tests cover
the API, sync and async job paths, binding, conversion, cleanup, ownership,
capacity, and a mocked speech-service boundary. A synthetic BG/EN benchmark was
run on 2026-11-30, and a 50-phrase short-BG benchmark on 2026-12-04 rejected a
reduced-context fast route; neither is a clinical validation. Physical
microphone/Brave/Chrome permission prompts remain a manual check.

The whisper.cpp image is pinned to release **v1.9.5** (source tarball SHA-256
`ff1a9053…0dc1720`). The default model is the measured
**Large-v3-Turbo Q8_0 multilingual** model
(`ggml-large-v3-turbo-q8_0.bin`, SHA-256 `317eb69c…e259a1`, about 834 MiB on
disk). The model is selected at image-build time with `WHISPER_MODEL` and
verified before use. CPU only; a multilingual model is required because
Bulgarian is a target language.

Supported `WHISPER_MODEL` values:

| Value | File | Size | Intended use |
|---|---|---:|---|
| `large-v3-turbo-q8_0` (default) | `ggml-large-v3-turbo-q8_0.bin` | 834 MiB | Selected latency/RAM/accuracy balance |
| `large-v3-turbo-q5_0` | `ggml-large-v3-turbo-q5_0.bin` | 547 MiB | Lower-memory 2 GB host fallback |
| `large-v3-turbo` | `ggml-large-v3-turbo.bin` | 1.5 GiB | Higher-memory alternative; slower than Q8_0 here |
| `large-v3-q5_0` | `ggml-large-v3-q5_0.bin` | 1.0 GiB | Quantized full large model |
| `large-v3` | `ggml-large-v3.bin` | 2.9 GiB | Original baseline; high memory and latency |
| `base-q5_1` | `ggml-base-q5_1.bin` | 57 MiB | Very fast fallback; not acceptable for Bulgarian clinical text |
| `base` | `ggml-base.bin` | 142 MiB | Original low-resource fallback |

Keep `WHISPER_MODEL_NAME` in the app environment equal to the selected
`WHISPER_MODEL`; the API returns it as the `model` field.

**Resource warning.** Measured peak container RSS was about **1.0-1.4 GiB for
Q8_0** and **3.6-3.8 GiB for full Large-v3**; these figures exclude the host OS
and the app/database containers. Q8_0 fits the compose 2 GiB speech limit with
headroom on a 4 GB+ host. On a genuinely 2 GB total host, use the
`large-v3-turbo-q5_0` fallback (about 0.8-0.9 GiB speech RSS) and reduce threads
to match the vCPU quota. The benchmark and proxy discussion are below.

## Measured performance and model choice (2026-11-30)

> The 2026-12-01 short-utterance investigation later in this document supersedes
> the older decode defaults in this section. The Q8_0 model choice is unchanged.

This benchmark was run locally on the development host: Intel Core i7-11800H,
8 physical / 16 logical CPUs, 7.6 GiB RAM available to Docker, WSL2 Docker,
whisper.cpp v1.9.5, CPU only. It is **not** a target-cloud benchmark and not a
clinical validation.

Method:

- Synthetic 16 kHz mono recordings were generated with local Piper TTS
  (`bg_BG-dimitar-medium`, `en_GB-alan-medium`) and a reference transcript for
  each. English: 9.9 s / 27.7 s / 59.7 s. Bulgarian: 9.9 s / 24.2 s / 54.3 s.
  Separate mixed BG/EN, pink-noise, and leading/trailing-silence samples were
  used for robustness checks. No real patient data was used.
- Each model ran in an isolated container with the same audio. One warm-up
  request was excluded; the selected model was measured over **three warm runs**
  per file. Model-load time was measured separately from ready-to-serve health.
- Inference time is the HTTP request wall time to the private whisper server.
  RTF = inference seconds / audio seconds. Peak RSS is the container cgroup
  `memory.peak`; it excludes the host OS and app/database containers. CPU
  utilisation is cgroup CPU seconds / wall seconds (for example 800% = 8 cores).
- WER/CER are normalized against the synthetic reference (punctuation removed;
  decimal numbers retained). They are a regression signal, not a clinical
  accuracy claim.

### Selected model: Large-v3-Turbo Q8_0, native build, 8 threads

| Audio | Language | Median inference | RTF | Peak RSS | CPU |
|---|---:|---:|---:|---:|---:|
| 9.9 s | EN | 36.6 s | 3.70 | 1.34 GiB | ~7.5 cores |
| 9.9 s | BG | 33.2 s | 3.37 | 1.34 GiB | ~7.4 cores |
| 27.7 s | EN | 34.4 s | 1.24 | 1.34 GiB | ~7.3 cores |
| 24.2 s | BG | 42.7 s | 1.76 | 1.34 GiB | ~7.0 cores |
| 59.7 s | EN | 83.5 s | 1.40 | 1.34 GiB | ~7.3 cores |
| 54.3 s | BG | 50.7 s | 0.93 | 1.41 GiB | ~6.8 cores |

Model load: ~0.6-3.6 s. Weights stayed loaded; repeat requests did not reload
them. Chosen compose limits: 8 CPUs, 2 GiB memory, 8 threads. A later live
cgroup check measured `memory.peak = 1.99 GiB` under inference, so the 2 GiB
limit is tight; use `WHISPER_MEM_LIMIT=3g` on a shared host or Q5_0 on a 2 GB
host.

### Model comparison (same synthetic audio)

| Model | Short (9.9 s) | Medium (24-28 s) | Long (54-60 s) | Peak RSS | Macro WER / CER | Decision |
|---|---:|---:|---:|---:|---:|---|
| Large-v3 (4 threads, baseline) | 63.7-65.1 s | 75.5-78.9 s | 138.4-161.7 s | 3.6-3.8 GiB | 0.245 / 0.114 | Too slow/heavy |
| Turbo Q5_0 (8 threads, native) | 49.3-49.8 s | 41.5-44.8 s | 59.2-86.6 s | 0.76-0.91 GiB | 0.245 / 0.113 | 2 GB fallback |
| **Turbo Q8_0 (8 threads, native)** | **33.2-36.6 s** | **34.4-42.7 s** | **50.7-83.5 s** | **1.34-1.41 GiB** | **0.236 / 0.103** | **Selected** |
| Turbo F16 (8 threads, native) | 33.5-36.8 s | 38.6-48.3 s | 74.0-96.2 s | 1.74-1.95 GiB | 0.221 / 0.101 | Slower/larger |
| Base Q5_1 (8 threads, native) | 2.8-4.0 s | 1.7-7.6 s | 11.0-15.3 s | 0.16-0.34 GiB | BG 0.81-0.98 | Not acceptable BG |

**Run counts:** the selected Q8_0 rows are medians of three warm runs per file.
The Large-v3, Q5_0, F16 and base medium/long rows are single warm runs (base
short is three): a prolonged Large-v3 batch on this WSL host showed severe
thermal/load drift, so those values are ranges, not claimed medians. The
selected model's three-run medians are the basis for the choice.

The Q8_0 advantage over Q5_0 was consistently measured on this CPU: Q5_0's
smaller file did not translate to lower latency, and Q8_0 had equal or better
Bulgarian results in this synthetic set. Full Large-v3 remained the slowest and
used about 2.7× the memory. F16 Turbo was slightly more accurate in English but
slower and used ~1.9 GiB. Base Q5_1 was fast but unusable for Bulgarian clinical
text. Accuracy errors in the accepted models still included names and drug
spellings; the benchmark is not a substitute for clinical validation.

### Short Bulgarian fast profile — measured and rejected (2026-12-04)

The short-BG route was re-benchmarked with 50 manually authored synthetic
Bulgarian clinical phrases (2.0-18.1 s; 47 at <= 15 s), generated with Piper
`bg_BG-dimitar-medium` at 16 kHz mono. The same clips used the production
request form: explicit `bg`, VAD, the Bulgarian medical prompt at >= 8 s,
`best_of=1`, no timestamps and no language probabilities. WER/CER and critical
facts were scored against the authored references, not Whisper output.

| Profile (route subset <= 15 s) | Items | WER | CER | Critical facts | Numbers | Text = Q8 full | Median | p90 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Q8_0 full context | 47 | 0.317 | 0.162 | 64.7% | 92.0% | 47/47 | 19.16 s | 21.82 s |
| Q5_0 full context | 47 | 0.316 | 0.152 | 63.5% | 92.0% | 33/47 | 24.96 s | 27.20 s |
| Base Q5_1 full context | 47 | 0.963 | 0.419 | 21.2% | 44.0% | 0/47 | 2.48 s | 3.82 s |
| Q8_0 `audio_ctx=768` | 47 | 0.465 | 0.253 | 60.0% | 86.0% | 20/47 | 9.20 s | 10.10 s |
| Q5_0 `audio_ctx=768` | 47 | 0.463 | 0.255 | 60.0% | 86.0% | 20/47 | 9.29 s | 11.30 s |

Findings:

- The 768-position profile nearly halved latency but **regressed clinical
  accuracy**: route-subset critical facts fell from 64.7% to 60.0%, number
  recall from 92.0% to 86.0%, clean items from 25/47 to 22/47, and only 20/47
  normalized transcripts matched full context. That is not acceptable for
  Bulgarian clinical terminology.
- Q5_0 was marginally different in WER but slower than Q8_0 in both profiles;
  it is a lower-memory fallback, not a fast Bulgarian model.
- Base Q5_1 remained fast but failed names, medications and numbers; it must
  never handle Bulgarian or Auto.
- **Decision: no fast Bulgarian route is added.** Explicit Bulgarian, Auto and
  English recordings continue to use the existing routes; Bulgarian stays on
  the full-context Q8_0 model. The measured `audio_ctx` speedup does not justify
  the accuracy regression, and a second large multilingual service is not
  introduced without a passing benchmark.
- The absolute synthetic accuracy is still not clinical validation: even the
  full-context model missed drug names and changed creatinine/eGFR terms on
  this Piper corpus. Real de-identified Bulgarian audio and clinician review
  remain required.

### Inference parameters tested

- **Threads:** 4 threads was the old setting. 8 threads gave a clear improvement
  (Q5_0 short: 72 s → 49 s; Q8_0 native short: ~30-36 s). 16 threads gave no
  meaningful gain over 8 and consumed ~14 cores, so 8 is the concurrency-safe
  choice.
- **Native CPU build:** `GGML_NATIVE=ON` (AVX2/AVX512/F16C on this host) gave a
  paired short-run improvement from 35.3 s generic to 30.3 s native; the final
  three-run medians varied 33-37 s with host noise. Keep the build arg off for
  images moved between heterogeneous hosts; compose sets it on for the dedicated
  self-hosted build.
- **`best_of=1`, `beam_size=1`:** the earlier test with other decode settings
  showed no useful gain. Re-tested on 2026-12-01 with the reduced-work response
  settings: `best_of=1` preserved the same normalized WER/key terms on four
  synthetic EN/BG clinical clips and reduced the short English case from
  25.3 s to 17.1 s. Adopted.
- **`no_timestamps`:** the earlier long-run check appeared to truncate a 60 s
  English transcript. Re-tested on 2026-12-01 with v1.9.5 on a 58 s English
  recording: `no_timestamps=false` produced 130 words / WER 0.553 in 46.7 s;
  `no_timestamps=true` produced 120 words / WER 0.485 in 37.4 s. The earlier
  truncation was not reproduced. The application never consumes timestamps, so
  they are now disabled.
- **Redundant language probabilities:** `verbose_json` by default runs a second
  `whisper_lang_auto_detect` pass after inference. The application only needs the
  language selected/detected by `whisper_full`, so
  `no_language_probabilities=true` is now sent. On the 3.9 s test this removed
  ~10-13 s without changing the transcript or language.
- **VAD:** adding the Silero VAD model made short/medium slower (36/42 s vs
  30/35 s) and did not reduce the silence test enough to justify another model;
  rejected for this demo.
- **Forced vs auto language:** forced `en`/`bg` is materially faster than
  `auto` (Q8_0 short 30-36 s vs 51 s; medium 34-43 s vs 52-55 s; long
  51-84 s vs 64-80 s). The AI Assistant defaults to the selected interface
  language automatically, which is explicit; the appointment scheduler and
  direct API clients may still choose `en`, `bg` or `auto`. Auto is convenient but pays the language-detection cost on every
  request and can misdetect short, accented English as Bulgarian.
- **Fast English path (2026-12-03):** a second private speech service runs the
  small multilingual `base-q5_1` model. The app routes **short explicit-English**
  recordings (≤ `VOICE_FAST_MAX_DURATION_SECONDS`, default 15 s) to it and keeps
  Bulgarian, Auto-detect and longer recordings on the large model. On synthetic
  English clinical questions the base-q5_1 service measured **1.1–2.3 s** versus
  **12.9–17.2 s** for large; a 10.2 s English question took **~3.1 s** on base-q5_1
  (fast path skips the medical prompt; it measured slower and did not fix drug spellings) versus **22.61 s** on large. On the same six English prompts the base-q5_1 transcript
  was semantically exact (capitalization/punctuation came from the model); one
  long summary misspelled “lisinopril” and formatted “HbA1c” oddly, so transcript
  review remains mandatory. On six Bulgarian clinical prompts the base-q5_1 model
  produced materially garbled terms, which is why it is never used for Bulgarian
  or Auto. The fast service has no published port and is optional; without it all
  requests use the large service. English recordings longer than 15 s stay on
  large to avoid the observed base-q5_1 degradation on longer summaries.
  The fast container uses 12 whisper threads on this 16-logical-CPU host (12
  CPUs allocated); on the same 10.2 s clip this reduced inference from 3.67 s
  (8 threads) to 1.26 s. End-to-end browser previews (including the 250 ms job poll) measured
  **1.5–3.4 s**, typically under 2.5 s; the 3.4 s run occurred while the full
  backend test suite was loading the host. A dedicated 8 s English AI Assistant
  recording produced its transcript in **2.33 s** (server `total_ms 1493.79`,
  `speech_ms 1213.81`, `model=base-q5_1`) with an exact transcript. Match
  `WHISPER_FAST_CPUS`/`WHISPER_FAST_THREADS` to the host; use 8/8 on an 8-vCPU host.
- **No timestamps in the application response:** the backend uses
  `verbose_json` only for the language field and text; no fabricated progress or
  token counts are exposed.

### Short-utterance latency investigation (2026-12-01)

The reported 40-41 s delay for the phrase **"Speech to text"** was reproduced
with a synthetic 3.9 s Piper/flite recording. The browser stop-to-preview
baseline was **38.2-44.4 s**; upload was **15-67 ms**, and the job/backend held
the request for **37.8-43.9 s**. Direct `/inference` calls from the app container
were **38.5-49.8 s** before any FastAPI conversion, confirming that the delay was
inside whisper.cpp, not browser upload, FFmpeg, or the async job wrapper.

Ablation on the same 3.9 s WAV (full 1500-token audio context, 8 threads):

| Request configuration | Wall time |
|---|---:|
| `auto`, `best_of=2`, timestamps, language probabilities | 37.4 s |
| `auto`, `best_of=1` | 33.1 s |
| `auto`, `best_of=1`, no timestamps | 34.9 s |
| `auto`, `best_of=1`, no timestamps, no language probabilities | 23.9 s |
| explicit `en`, same reduced-work request | 12.2 s |

The extra `verbose_json` language-probability pass cost ~10-13 s, auto language
detection cost another ~11 s, and `best_of=2` cost ~4 s on this host. The
final application request therefore sends `best_of=1`, `no_timestamps=true`,
and `no_language_probabilities=true`; it keeps full audio context and the
selected/detected language field.

Live browser results after the change, using the same 4.1 s recording and the
real authenticated async job route. The host showed substantial CPU
contention/thermal drift between sessions, so both sessions are reported:

| Host condition | Mode | Stop-to-preview | Upload | Probe | FFmpeg | Speech request |
|---|---|---:|---:|---:|---:|---:|
| Normal load | Auto-detect | 28.2-30.3 s | 21-41 ms | 235-259 ms | 106 ms | 27.3-28.2 s |
| Normal load | English selected | 14.0-16.1 s | 20-34 ms | 219-298 ms | 86-100 ms | 12.5-14.3 s |
| Normal load | Bulgarian selected | 16.0 s | 24 ms | 201 ms | 73 ms | 13.4 s |
| Elevated load (7.9-9.8) | Auto-detect | 38.6-42.7 s | 23-42 ms | 265-460 ms | 131-178 ms | 36.9-42.2 s |
| Elevated load (7.9-9.8) | English selected | 18.1-22.3 s | 23-39 ms | 315-409 ms | 126-165 ms | 17.0-21.9 s |
| Elevated load (7.9-9.8) | Bulgarian selected | 20.3-24.4 s | 26-29 ms | 201-266 ms | 73-90 ms | 13.4-23.9 s |

A same-session direct ablation under elevated load measured **56.9 s** for the
old `auto/bo2/timestamps/language-probabilities` request, **37.3 s** for the
optimized auto request, and **17.7 s** for explicit English. The relative gain
is stable; absolute times move with host load.

The first request after a speech-container restart was **13.06 s** (explicit
English), followed by 13.16 s and 14.33 s; model load was 1.75 s. There is no
per-request model load or warm-up penalty.

Model comparison on the same synthetic short input, using the reduced-work
request unless noted:

| Model | Explicit EN | Auto | Peak cgroup RSS | Accuracy / decision |
|---|---:|---:|---:|---|
| Turbo Q8_0 (current) | 11.8-14.3 s | 22.1-30.3 s | 1.99 GiB | Same BG/EN synthetic WER/key terms; keep |
| Turbo Q5_0 | 23.9 s | 42.3 s | 0.79 GiB | Same BG/EN synthetic WER/key terms; memory fallback only |
| Turbo F16 | 22.8 s | 43.5 s | 1.85 GiB | Same BG/EN synthetic WER/key terms; slower/larger |
| Full Large-v3 Q5_0 | 23.5 s | 40.5 s | 1.58 GiB | Full-model check, not accuracy-scored in this pass; slower |
| Full Large-v3 F16 | 40.1 s | 59.6 s | 3.60 GiB | Not selected; too slow/heavy |

Threads: 4 threads was much slower (21.9-22.9 s explicit, 39.2-43.6 s auto);
8 threads matched the 8-CPU quota and was fastest; 12 threads caused severe
throttling (196.6 s throttled) and was slower. No thread increase was adopted.

Reduced `audio_ctx` was tested and **rejected**: `audio_ctx=512` made the exact
English phrase 3.7 s explicit, but a Bulgarian clinical clip dropped from WER
0.625 to 4.0 and lost metformin/number terms. The 2026-12-04 50-phrase
short-BG benchmark confirmed that `audio_ctx=768` nearly halved latency but
regressed critical facts (64.7% -> 60.0%) and number recall (92.0% -> 86.0%);
see “Short Bulgarian fast profile” above. Full context is retained because the
task requires avoiding a Bulgarian recognition regression.

Residual: the safe explicit-language path is ~14-22 s stop-to-preview depending
on host contention; Auto remains ~28-43 s because language detection is part of
inference. The 5-10 s target is not met on this host without a smaller model or
reduced audio context, both of which failed the accuracy tests above. The memory limit remains
2 GiB with one inference slot; Q8_0 peak was 1.99 GiB, so this is tight and a
3 GiB limit is advisable if the host is shared.

### Audio preprocessing, VAD and medical prompts (2026-12-02)

The baseline conversion remains mono 16 kHz PCM WAV with the existing bounded
upload, duration, and cleanup rules. Preprocessing is **opt-in**; the default
is `none`. The benchmark used the same synthetic BG/EN recordings at clean and
controlled 10 dB SNR pink noise.

| Variant | Clean macro WER / key terms | Noisy 10 dB macro WER / key terms | Prep time | Decision |
|---|---|---|---:|---|
| None | 0.439 / 23 | 0.483 / 23 | 0 ms | **Default** |
| High-pass 70/80/90 Hz | 0.463 (80 Hz) / 23 | 0.483 / 23 | 110-200 ms | No stable gain |
| `afftdn` (nr=12, nf=-40) | 0.419 / 23 | 0.483 / 23 | 120-200 ms | Opt-in only |
| `arnndn` (cb.rnnn) | 0.440 / 23 | 0.470 / 24 | 160-393 ms | Benchmark-only; inconsistent EN/BG key terms |

High-pass cutoffs 70/80/90 Hz had identical short-recording WER and key terms;
80 Hz was marginally fastest. `afftdn` improved one Bulgarian appointment
(WER 0.526→0.447) but did not consistently help English or remove key-term
errors. `arnndn` helped the noisy Bulgarian appointment (0.579→0.526,
6→7/12 keys) but changed English short keys from 3→2. No filter is enabled
globally because the evidence is not consistent enough to risk clinical terms.

**Silero VAD** is now included in the speech image:
`ggml-silero-v6.2.0.bin`, SHA-256
`2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987`.
The server is started with `-vm /models/ggml-silero-v6.2.0.bin` but **not**
`--vad`; the backend opts in per request. Conservative settings are threshold
0.35, min speech 250 ms, min silence 500 ms, speech padding 300 ms, overlap
0.15 s. They preserved short, quiet (-30 dB), loud/clipped, and two-segment
Bulgarian recordings.

| VAD case | Without VAD | With VAD |
|---|---:|---:|
| 4 s clean EN/BG | 19.7/19.8 s | 19.2/19.7 s (same WER) |
| 8 s silence-only | 17.5 s, fabricated 16-char text | **0.59 s, empty** |
| 20 s speech + silence | 18.9-19.7 s | 20.4-21.4 s (no speed gain; 30 s padding) |
| 60 s speech + long silence | 37.7 s | **25.8 s** (VAD detected 4.6 s speech) |
| 16 s BG appointment | 22.7 s | 24.8 s with prompt (same WER) |

VAD is enabled by default because it eliminates silence-only fabrication and
reduces long-silence inference time. It does not reduce short-clip latency
because whisper.cpp pads each chunk to 30 s; that is documented rather than
claimed as a speed win. The final live browser regression with VAD active was
**28.2 s auto** for the 4.08 s exact phrase (prompt skipped) and **1.23 s with
no speech** for silence. A 16.2 s Bulgarian appointment measured **13.98 s**
when explicit Bulgarian was supplied with VAD plus the BG prompt; the AI
browser path itself is now auto-only.

**Language prompts** are short, local strings and contain no patient data:

- English: `Clinical conversation. Medical history, diagnosis, blood pressure,
  hemoglobin, creatinine, potassium, sodium, glucose, ultrasound,
  electrocardiogram, hypertension, diabetes.`
- Bulgarian: `Медицински разговор. Анамнеза, диагноза, артериално налягане,
  хемоглобин, креатинин, калий, натрий, глюкоза, ехография,
  електрокардиограма, хипертония, захарен диабет.`

Prompts are sent only when an explicit EN/BG language is supplied by the
AI selector, scheduler or API **and** the decoded recording is at least 8 s.
Auto-detect cannot receive a prompt because the spoken language is unknown
before inference. Measured effects:

| Case | No prompt | With prompt |
|---|---|---|
| BG appointment (16 s) | WER 0.526, keys 6/12 | **WER 0.474, keys 9/12** |
| BG lab/clinical (12.6 s) | WER 0.658, keys 3/9 | **WER 0.605, keys 5/9** |
| EN appointment (17.5 s) | WER 0.103, keys 12/13 | unchanged |
| EN lab/clinical (14.5 s) | WER 0.455, keys 7/9 | unchanged |
| EN short (4.5 s) | WER 0.500, keys 3/5 | 0.625, keys 2/5 → **skipped by 8 s rule** |
| Silence-only + prompt | fabricated 49 chars | **empty with VAD** |

The 8 s threshold is the measured compromise: it keeps the short English
regression out of production while preserving the long Bulgarian benefit.
Prompts are configurable through `VOICE_PROMPT_*`.

Browser microphone constraints in headless Chromium (Brave was not installed
in this environment): channelCount 1, echoCancellation true, noiseSuppression
true, autoGainControl false, negotiated 48 kHz. When AGC was omitted, Chromium
applied it as true; the app now sets it explicitly to false to avoid automatic
background-noise amplification. `channelCount: 1` matters: an all-false probe
negotiated 2 channels at 44.1 kHz.

### Concurrency, memory and proxy reliability

The app enforces `VOICE_MAX_CONCURRENT_INFERENCES` (default 1) with a
process-wide semaphore. A second synchronous request or job creation receives a
controlled `429` rather than competing for CPU/RAM. The speech service itself is
single-instance in compose, has 8 CPUs and a 2 GiB limit, and the AI/scheduler
job queue holds at most the configured active jobs.

Even the optimized forced-language long request took 83.5 s server-side on this
host; auto-language long took 80.5 s in the single-run check. Adding upload,
FFmpeg and browser polling makes the complete flow too close to Cloudflare's
~100 s request deadline for comfort. Both browser voice surfaces therefore use
the asynchronous job workflow. The synchronous route remains for direct API
compatibility; large synchronous clients should switch to jobs. Async does not
make inference faster; it prevents a proxy deadline from becoming a lost
transcript.

## AI Assistant voice input

The top-level **AI Assistant** (`ai.html`) uses the same speech service and
audio pipeline as appointment scheduling. Both browser voice surfaces use the
authenticated short-lived job route (`POST /api/v1/voice/transcriptions/jobs`
plus owner-only polling); the synchronous
`POST /api/v1/voice/transcriptions` route remains available for compatibility
and direct API clients. A long auto-language recording therefore does not hold
one HTTP request open past a proxy deadline.

- The microphone is shown only for accounts with `appointment:write`, matching
  the voice endpoint's server-side permission. Accounts without it (including
  Nurses when the clinic disables `nurse:appointment:write`) do not see an
  apparently functional control.
- The AI Assistant and AI Patient composers do **not** show a spoken-language
  selector: their voice transcription language automatically follows the active
  interface language (English UI → `en`, Bulgarian UI → `bg`) and updates when
  the interface language changes. This skips auto-detection, which is faster and
  avoids short English clips being misdetected as Bulgarian. On AI Patient the
  transcript is appended to the editable question box and is not submitted until
  the doctor presses **Send question**. The appointment scheduler keeps its
  separate manual transcript-language selector, and direct API clients may still
  send `en`, `bg` or `auto` explicitly.
- Recording reuses the shared `voice-recorder.js` MediaRecorder lifecycle:
  permission request, `dataavailable` collection, the final `stop` event,
  microphone-track release, a 60-second auto-stop, and in-memory-only audio.
- The voice UI replaces the ordinary textarea/action row **inside the existing
  composer container** while voice mode is active. It is not a separate panel
  underneath the composer and does not create a second card.
- States are announced visibly and through a polite live region: idle,
  requesting permission, recording with a large timer and a 32-bar real RMS
  waveform, transcribing with a scanning processing line and an elapsed
  processing timer, voice-message preview, and error with retry. No fabricated
  percentages are shown. Stop and Cancel are separate native controls; Cancel
  aborts polling and sends a best-effort job cancellation.
- On success the transcript opens in a host-owned preview with a microphone
  indicator, **Voice message ready**, the recording duration and detected
  language, a directly editable transcript textarea, a secondary **Cancel**, and
  a primary **Send voice message** button. The transcript is always editable in
  place; there is no Edit text/Save changes toggle. It is **not** inserted into
  the ordinary text composer, and it is never submitted automatically. An
  unchanged transcript sent with **Send voice message** is stored as `voice`;
  editing it changes the action to **Send as text** and stores it as `typed`.
- The doctor reviews or edits the text and explicitly presses **Send voice
  message**. Only then is a voice-originated user bubble added to the existing
  chat, the transcript posted through the existing `POST /api/v1/ai/ask`
  workflow, the normal answer/citation renderer used, and the voice preview
  cleared. The typed composer draft remains untouched throughout. The chat
  bubble carries the microphone icon, **Voice message** label, duration and
  transcript; the transcript keeps its detected language instead of being
  translated with the interface.
- The voice-origin label is frontend presentation metadata for the current page
  session; the conversation API has no source field, so the label is not
  reconstructed from server history after a reload.
- Only the reviewed text reaches `/ai/ask`; the audio Blob never does. The
  submitted question then follows the existing configured LLM provider and
  conversation-history behavior. This does not claim that the LLM never sees
  submitted transcript text.
- A late transcription is discarded if the conversation changed while it was
  uploading, using a sequence token plus conversation-key check; the pending
  job is cancelled. Duplicate Send presses and duplicate transcription uploads
  are blocked. Job creation, status and cancellation all use the existing
  session authentication, CSRF handling and `appointment:write` gate.
- The job worker keeps audio in a private temp directory only while it runs;
  the transcript is held in process memory for a short TTL (600 seconds by
  default), never in the database, browser storage or logs. This in-memory
  store is valid for the current single app replica; multi-replica deployments
  need a shared job store/queue and shared capacity guard.

## Reusable voice-input component

`frontend/assets/js/voice-input.js` is the reusable recorder/state component;
`frontend/assets/css/voice-input.css` owns its circular orb and the integrated
dark recording surface. It renders a button host and a surface host, so a page
can place both inside its own composer without adopting the AI Assistant
layout. The host collapses the surface host while idle or previewing, so the
empty component never steals width from the normal textarea or preview.

```js
import { createVoiceInput } from './voice-input.js';

const voice = createVoiceInput({
  buttonHost: document.getElementById('voice-button'),
  surfaceHost: document.getElementById('voice-surface'),
  language: 'en',                   // 'auto' | 'bg' | 'en'; AI Assistant defaults to the UI language
  transcribe: ({ blob, language, signal }) => api.postForm(
    '/voice/transcriptions',
    formDataFor(blob, language),
    { signal },
  ),
  onRecordingStart: () => { /* optional */ },
  onRecordingStop: ({ seconds }) => { /* optional */ },
  onTranscriptionStart: () => { /* optional */ },
  onTranscriptionComplete: ({ text, language, model }) => {
    /* the host owns preview editing and confirmation */
  },
  onCancel: ({ phase }) => { /* optional */ },
  onError: (error) => { /* optional */ },
});
```

The returned API exposes `start()`, `stop()`, `cancel()`, `retry()`,
`reset()`, `setLanguage(language)`, `setDisabled(boolean)`, `isBusy()`,
`isActive()`, `getState()` and `destroy()`. The component owns the MediaRecorder
lifecycle through `voice-recorder.js`, a 32-bar waveform driven by real Web
Audio RMS levels, the `00:00` timer, Stop/Cancel/Retry actions, a polite status
region, 60-second auto-stop, final-chunk handling, track/AudioContext cleanup,
duplicate-upload prevention and a sequence token for stale results. It has no
AI request, patient, transcript-preview or chat logic; the host supplies the
transcription callback and owns the preview and submission.

The AI Assistant uses `language: 'en'` or `'bg'` by default from the selected
interface language, with `'auto'` available in its selector. It polls the owned
job, validates the returned text through its conversation-aware callback,
renders the directly editable preview and waits for an explicit **Send voice
message**. The appointment scheduler retains its own
dedicated large orb and manual language selector.

## Why this shape

The browser Web Speech API is not the engine. It is not consistently available,
may send audio to a vendor cloud, and gives no control over retention. The
demo instead uses:

1. `navigator.mediaDevices.getUserMedia({audio})` after an explicit click,
2. `MediaRecorder` with feature-detected MIME types,
3. an authenticated FastAPI route that bounds, converts, and forwards the audio,
4. a private self-hosted whisper.cpp service,
5. an editable transcript, then an AI **proposal** that the doctor must review,
6. a normal appointment `POST` after explicit confirmation.

## Data flow

```text
Browser
  getUserMedia -> MediaRecorder (in-memory chunks)
    |
    | multipart POST /api/v1/voice/transcriptions/jobs   (browser voice UIs, async)
    | multipart POST /api/v1/voice/transcriptions        (sync API compatibility)
    | file + language=auto|en|bg, CSRF cookie/header, session cookie
    v
FastAPI (app/api/v1/voice.py, app/services/voice.py)
  authn session -> authz appointment:write -> per-user limiter
  BodySizeLimitMiddleware: exact-route allowance (default 4 MiB, hard cap 8 MiB)
  stream to private temp dir (0700) / source file (0600)
  FFprobe duration -> reject > VOICE_MAX_DURATION_SECONDS (default 60)
  FFmpeg -> 16 kHz mono PCM WAV, fixed args, timeout
  bound converted size; verify with Python wave
  process-wide inference semaphore -> controlled 429 when full
    |
    | POST {WHISPER_BASE_URL}/inference (multipart WAV + language)
    v
Private whisper.cpp container (CPU, Large-v3-Turbo Q8_0 multilingual)
    |
    v
{text, language, model, duration_seconds}
    |
    +--> scheduler: 202 job_id -> authenticated polling -> editable transcript
    |    -> appointment proposal/confirm
    |
    +--> AI Assistant: 202 job_id -> authenticated polling -> editable preview
         -> explicit Send voice message -> AI answer
```

With `language=auto` the browser sends no language preference: whisper.cpp
detects Bulgarian or English from the audio and `verbose_json` returns
`language`, `detected_language`, and `language_probabilities`. The backend
reports the detected code in the response and uses it for the optional
transcription-correction check. Only Bulgarian and English are accepted: if the
model detects any other language, the backend rejects the request with `400`
and no transcript is produced. A manual `bg`/`en` choice always overrides
detection, so a doctor can correct a noisy or ambiguous recording.

Audio never reaches the LLM. The interpreter receives text only.

## Browser capture rules

- Feature detection: if `getUserMedia` or `MediaRecorder` is missing, the UI
  says so and keeps the manual transcript editor.
- MIME candidates in order: `audio/webm;codecs=opus`, `audio/webm`,
  `audio/ogg;codecs=opus`, `audio/mp4`; `isTypeSupported` is used when present.
- The primary UI is a circular orb with idle, requesting, recording,
  processing, preview, and error states. The integrated AI composer replaces
  the textarea rather than opening a second panel. **Stop recording** uploads;
  **Cancel recording** discards without uploading.
- A Web Audio `AnalyserNode` drives 32 waveform bars from actual microphone RMS
  while recording. If Web Audio is unavailable the bars remain flat; no
  fabricated levels or percentages are shown. Processing displays an elapsed
  timer and a scanning line.
- Recording stops automatically at 60 seconds. The final `dataavailable`/`stop`
  events are awaited before microphone tracks are released, with a 1.5-second
  safety timeout. Tracks and the AudioContext are also released on cancel,
  clear, and page hide. In the Chromium E2E, a 4.1 s fake capture produced a
  bounded WebM/Opus Blob (about 30 KB); FFprobe/FFmpeg and the backend reported
  a decoded duration of 4.08-4.14 s, so the upload was not truncated.
- Audio chunks stay in a JavaScript `Blob` in memory. There is no
  `localStorage`/`sessionStorage`, no IndexedDB, no background listening, and
  no upload until the user stops the recording. The blob is released after the
  upload attempt.
- The transcript is a normal editable `<textarea maxlength="2000">`. Manual
  typing works with no microphone at all.
- No audio object URL is retained; a new recording replaces the in-memory blob.

## Server limits and cleanup

| Control | Value | Notes |
|---|---|---|
| Global request body | 1 MiB | unchanged for every route |
| Voice route body | `VOICE_MAX_UPLOAD_BYTES` default **4 MiB** | exact matches for `POST /api/v1/voice/transcriptions` and `POST /api/v1/voice/transcriptions/jobs`; middleware clamps to a hard **8 MiB** ceiling |
| Audio duration | `VOICE_MAX_DURATION_SECONDS` default **60 s** | FFprobe before conversion and PCM frame count after conversion |
| Converted WAV | 16 kHz, mono, 16-bit PCM | bounded size; re-read with Python `wave` |
| FFmpeg/FFprobe timeout | `VOICE_FFMPEG_TIMEOUT_SECONDS` default 30 s | argument lists, never a shell; no user-controlled filenames/extensions |
| Temp storage | per-request `TemporaryDirectory` (`0700`), source `0600` | sync: removed in `finally`; async: private per-job dir removed by the worker |
| Request rate | 12/min per user | in-process sliding window (same limitation as the AI limiter) |
| Inference capacity | `VOICE_MAX_CONCURRENT_INFERENCES` default 1 | process-wide semaphore; excess sync requests/jobs get `429` |
| Async job TTL | `VOICE_JOB_TTL_SECONDS` default 600 | transcript held in memory only; audio deleted at worker finish |
| Async job storage | in-process dictionary + temp dir | single app replica only; no DB transcript history |
| Speech call | `WHISPER_TIMEOUT_SECONDS` default 300 s | controlled `503` on timeout/unreachable/malformed |
| Transcript/audio retention | **none** | audio and transcript content never logged, written to audit rows, or stored in PostgreSQL or web storage; a metadata-only `voice.transcription` audit row records actor/outcome/request id on success |

Accepted media types are `audio/*` plus the practical browser containers
`video/webm`, `video/mp4`, `application/ogg`, and `application/octet-stream`.
The type header is only a fast check: FFprobe/FFmpeg must decode the bytes, and
the converted file is verified before it is sent onward.

**MediaRecorder WebM without a duration tag.** Browser `MediaRecorder` writes a
streamed WebM and often omits the container/stream duration (`N/A`). This is
valid audio. The server tries the format duration, then the audio-stream
duration, then the last packet timestamp. If all metadata is absent, it decodes
at most the accepted duration plus a small margin and rejects the recording from
the converted PCM frame count if it is too long. This prevents both the old
false “could not be read as audio” error and silent truncation of over-limit
recordings.

## Private speech service

`docker-compose.yml` defines an optional `speech` service with the `speech`
profile and **no published port**. The image:

- builds whisper.cpp v1.9.5 from the checksum-verified release tarball,
- downloads the model selected by `WHISPER_MODEL` (default
  `ggml-large-v3-turbo-q8_0.bin`) and verifies its SHA-256 before copying it
  into the runtime image,
- compiles for AVX2/AVX512/F16C when `WHISPER_NATIVE=ON` (compose default on a
  dedicated self-hosted build host); keep `OFF` for heterogeneous image moves,
- runs as a non-root user, CPU only (`--no-gpu`), 8 threads by default
  (`WHISPER_THREADS`) with a compose CPU limit of 8 and a 2 GiB memory limit,
- serves `/inference` on port 8080 inside the compose network.

Enable it locally:

```bash
# 1. Build/start the private speech service (the first build downloads the
#    selected Q8_0 model and compiles whisper.cpp). On a 2 GB host use Q5_0:
#      WHISPER_MODEL=large-v3-turbo-q5_0 \
#      WHISPER_MODEL_NAME=large-v3-turbo-q5_0 \
#        docker compose --profile speech up --build
docker compose --profile speech up --build

# 2. Compose starts both private services and points the app at
#    http://speech:8080 (large) and http://speech-fast:8080 (base-q5_1 fast
#    English). Override the origins in the repo-root .env only when needed.
```

The backend must be restarted after changing `WHISPER_BASE_URL`. Without the
speech profile the app still starts; the transcription endpoint returns 503.
Verify the service from inside the network (the port is intentionally not
published):

```bash
docker compose exec speech curl -fsS http://127.0.0.1:8080/ >/dev/null && echo speech-ok
docker compose exec app python -c "import os; print(os.environ.get('WHISPER_BASE_URL'))"
```

If the speech service is absent or `WHISPER_BASE_URL` is unset, the endpoint
returns `503 dependency_unavailable`; manual appointment scheduling and the
editable transcript path keep working.

### Authentication modes

| `WHISPER_AUTH_MODE` | Behaviour | Intended use |
|---|---|---|
| `none` | no Authorization header | local compose private network |
| `bearer` | `Authorization: Bearer ${WHISPER_BEARER_TOKEN}` | a private service fronted by a shared-secret proxy |
| `gcp_iam` | fetches a Cloud Run ID token from the GCE metadata server with `WHISPER_AUDIENCE`; cached in-process | Cloud Run service-to-service (supported in code/docs, **not verified here**) |

Bearer tokens and ID tokens are secrets: never put them in the frontend, query
strings, logs, or audit rows. The backend redacts sensitive config fields.

### Cloud Run notes (not a deployment claim)

The current demo deployment target is Render + Cloudflare + Neon. Cloud Run
support for the speech image is documented for a later move only:

1. Build/push `speech/Dockerfile` to Artifact Registry.
2. Deploy it with **no public invoker** (private service).
3. Set `WHISPER_BASE_URL` to the service URL, `WHISPER_AUTH_MODE=gcp_iam`, and
   `WHISPER_AUDIENCE` to that URL.
4. Grant the backend runtime service account `roles/run.invoker` on the speech
   service.
5. Verify metadata-token fetch and IAM from the actual runtime before claiming
   it works. Cross-cloud IAM (Render → Cloud Run) is a known blocker; it is not
   claimed to work.

## Manual real-audio verification

Use a **synthetic/demo recording only**; this repository is not cleared for
real patient data. The checker exercises the same path as the browser: login,
CSRF, multipart upload, FFmpeg conversion, private whisper.cpp, and the returned
editable transcript. It never saves the audio or transcript.

```bash
# 1. Ensure the private speech profile and app are running.
docker compose --profile speech up -d
curl -fsS http://localhost:8000/health/ready >/dev/null && echo app-ready

# 2. Record a real sample (Linux/PulseAudio or PipeWire; macOS uses avfoundation).
ffmpeg -f pulse -i default -t 20 -ac 1 -ar 16000 /tmp/voice-sample.wav

# 3. Run the checker from the backend virtualenv.
cd backend
uv run python ../scripts/check_voice_transcription.py \
  --audio /tmp/voice-sample.wav --language bg --expect "Елена"

# Optional: also exercise the AI proposal (503 is a soft warning because
# transcription already succeeded).
uv run python ../scripts/check_voice_transcription.py \
  --audio /tmp/voice-sample.wav --language en --interpret
```

The checker reads `DEMO_DOCTOR_EMAIL` / `DEMO_DOCTOR_PASSWORD` from
`backend/.env`; it never prints or accepts the password on the command line.
Use `--email` / `--password-env` to override the account. `--expect` makes the
command fail when a phrase is missing, which is useful for repeatable checks.

A public whisper.cpp speech sample can validate the plumbing without a
microphone:

```bash
curl -fsSL -o /tmp/jfk.wav \
  https://github.com/ggerganov/whisper.cpp/raw/master/samples/jfk.wav
cd backend
uv run python ../scripts/check_voice_transcription.py \
  --audio /tmp/jfk.wav --language en --expect "ask not"
```

The expected transcript is the JFK line beginning “And so my fellow Americans
ask not what your country can do for you…”. This checks real speech audio and
the private speech service. The synthetic BG/EN benchmark is above; real
de-identified clinical/accent audio remains future validation work.

### Example request in the doctor UI

The voice card now has a **What to say** block with a complete example and an
**Insert example request** button. It is deterministic local copy (not an
LLM-generated suggestion), so it works with or without an LLM key. The example
switches between Bulgarian and English with the transcript-language selector.
A complete request names the patient (or MRN), the day/time, the duration or
visit type, and a short reason. Example:

> Book a 30-minute follow-up visit for Elena Georgieva, MRN-0001, next Monday
> at 10:00. Reason: blood pressure review.

The inserted text remains editable; nothing is created until the doctor reviews
the proposal and explicitly creates the appointment.

## AI proposal boundary

`POST /api/v1/appointments/interpret` calls the LLM with **`tools=[]`**. The
model receives the doctor's text and a clinic-local anchor date/time, and
returns strict JSON with a patient search phrase and local date/time. It never
receives a patient id, doctor id, or UTC timestamp as a choice.

The server then:

- resolves the patient only through the existing read-only MCP tool
  `search_authorized_patients` (the MCP tool count stays **seven**),
- converts Europe/Sofia wall time to UTC and rejects DST holes/folds,
- checks working hours, time off, doctor overlap, and patient overlap,
- returns a non-persisted proposal with `can_confirm` and warnings.

The proposal cannot create, reschedule, or cancel anything. Confirmation is a
separate `POST/PATCH /api/v1/appointments` that repeats authorization and all
validation under advisory locks. The AI is never the author of a scheduling
mutation.

**External LLM boundary.** Transcription is local to the private speech
service; the AI proposal step is separate. When `LLM_API_KEY` is configured
(or `LLM_ENABLED=true`), pressing **Propose appointment** sends the edited
transcript (which may contain a patient name) to the configured external LLM
provider. When no key is configured or `LLM_ENABLED=false`, the endpoint fails
closed with `503` and no external call is made. Do not enter real patient data
in any configuration.

## Threat notes

- **Prompt injection through a transcript**: the transcript is untrusted input;
  it is labelled as such in the prompt. The model has no tools and cannot emit a
  write. Deterministic input guardrails still apply.
- **SSRF**: `WHISPER_BASE_URL` is server-side configuration, validated to be an
  http(s) origin without credentials/path/query; it is never derived from a
  request.
- **Decompression/size abuse**: the upload cap applies to the compressed bytes,
  but duration and converted PCM size are separately bounded so a small,
  long-duration file cannot bypass the intent of the limit.
- **Path traversal**: uploaded filenames are ignored; the server uses fixed
  names inside a private temp directory.
- **Audio/transcript leakage**: no audio or text is logged or audited. Error
  messages to clients are generic; subprocess stderr is not echoed.
- **Microphone abuse**: the browser requests the microphone only after a click;
  the server sends `Permissions-Policy: microphone=(self)` and keeps camera,
  geolocation, and other sensors disabled.

## Verification checklist

- [x] `POST /voice/transcriptions` auth/permission/CSRF and empty/bad/oversized
      audio handling.
- [x] Real FFmpeg/FFprobe conversion and 16 kHz mono PCM verification in tests
      on the development host.
- [x] Temp directory cleanup after success and failure.
- [x] Mocked whisper.cpp success, 429, unreachable, malformed JSON, and
      not-configured `503` paths.
- [x] `language=auto` detection returns the detected `en`/`bg` code; a manual
      language always overrides detection, and any other detected language is
      rejected with `400`.
- [x] Global 1 MiB body limit preserved; voice route allowance is exact and
      hard-clamped.
- [x] AI interpreter `tools=[]`, patient resolution through the existing MCP
      tool, DST/conflict warnings, proposal-only behaviour, and explicit create.
- [x] Speech image builds from the checksum-verified release/model, reports
      healthy, and answers `/inference`.
- [x] Live local path: authenticated multipart upload → backend FFmpeg →
      private whisper.cpp Q8_0 → HTTP 200 with `{text, language, model,
      duration_seconds}`.
- [x] Async job path: `POST /voice/transcriptions/jobs` → `202`; owner-only
      status polling; completed transcript; foreign/unknown jobs concealed as
      `404`; DELETE cancellation; capacity `429`; failed-job error mapping;
      worker temp cleanup. Covered by API tests and a real Chromium flow.
- [x] Real-speech checker `scripts/check_voice_transcription.py` ran the public
      whisper.cpp JFK sample through the live stack and returned the expected
      “ask not…” transcript; `--expect` and the optional `--interpret` proposal
      path both executed. Accuracy on Bulgarian/clinical vocabulary still needs
      its own benchmark.
- [x] A MediaRecorder-style WebM with `format=duration: N/A` (created by piping
      the JFK sample through FFmpeg) transcribed successfully; packet-timestamp
      fallback and no-metadata conversion duration checks are covered by tests.
- [x] The live smoke transcript did **not** appear in the app or speech-service
      logs, and it is not written to audit or PostgreSQL.
- [x] The doctor UI includes a deterministic Bulgarian/English “What to say”
      example and an **Insert example request** action; the inserted transcript
      remains editable and is not auto-submitted.
- [x] “Did you mean?” transcript suggestions: the live endpoint proposed
      `Елена Георгиева / MRN-0001` from `Elena Georgievah` plus
      `M-R-N-0-0-0-1`; applying the suggestion corrected both spans in the
      editable transcript without submitting anything.
- [x] The live Q8_0 container loaded `ftype = 7`, `n_text_layer = 4`,
      `model size = 873.55 MB`; the API returned `model=large-v3-turbo-q8_0`.
- [x] The live app sync endpoint returned HTTP 200 with
      `model=large-v3-turbo-q8_0`, `language=en`, and the correct JFK transcript.
- [x] Real Chromium + real backend async flow: fake microphone recording →
      `202` job → owner-only polling → directly editable preview. The pre-optimization
      baseline was 41.9 s; after the 2026-12-01 request/decode changes the same
      short sample measured **28.2-30.3 s auto** and **14.0-16.1 s explicit
      English**, with a first-after-restart result of 13.06 s. The browser never
      called the sync transcription route. The preview was directly editable and was
      not auto-sent.
- [x] Live long async job: a 59.73 s English recording returned `202` in
      0.03 s, reached `completed` in 76.3 s through owner-only polling, and the
      app temp directory was empty afterwards. This validates the proxy-deadline
      workaround separately from inference improvement.
- [x] Live capacity: while one async job was processing, a second job creation
      returned `429` with `Retry-After: 2`; the first completed normally.
- [x] Synthetic BG/EN benchmark: Q8_0 selected over Q5_0/F16/Large-v3/Base on
      latency, memory and synthetic accuracy; selected Q8_0 medians are
      three-run values. See the benchmark section above.
- [x] Integrated AI voice surface state machine covered by render/component
      tests: idle, requesting, recording (32 real-level bars), processing with
      elapsed timer, preview, error/retry, cancel, cleanup and stale response
      protection. Async job polling and cancellation are covered in the render
      suite.
- [x] Scheduler voice state machine and async job flow covered by the render
      suite: listening, processing, transcript, corrections, proposal and
      explicit confirmation.
- [ ] Physical microphone/Brave/Chrome permission prompt and screen-reader
      output still need manual verification; headless Chromium used a fake audio
      device.
- [ ] Real de-identified Bulgarian/English clinical audio and accent validation;
      the current benchmark is synthetic Piper TTS.
- [ ] Cloud Run private-service IAM / metadata-token path.
