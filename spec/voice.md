# Voice API

The Lampson host transcribes speech, runs the agent, and synthesizes audio. A client
can record and play audio with its own controls. Use HTTPS and an existing
workspace API key with access to the intended agent. The server scopes transcription
jobs, turns and approvals to that key and applies the selected agent's permissions.

All paths below are relative to `/w/<workspace>/v1`. Send the key as
`Authorization: Bearer <key>`.

| Method and path | Use |
| --- | --- |
| `GET /voice` | Discover speech and transcription availability, transcription mode, input duration limit and chunk size in bytes. |
| `POST /voice/transcriptions` | Open an upload with `{ "mode": "parakeet", "format": "pcm_s16le" }`. Use the mode from status. For WAV use `"wav"` or omit the format. |
| `POST /voice/transcriptions/<id>` | Send `{ "index": 0, "audio": "<base64>", "final": false }`. Increase the index for each block. Set `final` on the last block. |
| `GET /voice/transcriptions/<id>` | Poll for `phase`. Read `text` when it is `done`. The `error` and `cancelled` phases also end the job. |
| `POST /voice/transcriptions/<id>/cancel` | Cancel recording upload or transcription. |
| `POST /voice/turns` | Send transcribed `text` with optional `to`, `thread` and `session`. Reuse the returned `session` between turns. |
| `GET /voice/turns/<run>/events` | Open an SSE stream. Use `done.data.text` as the spoken reply. |
| `POST /voice/turns/<run>/approve` | Respond to an `approval_request` with its `id` and a boolean `decision`. |
| `POST /voice/turns/<run>/stop` | Request that the agent stop the turn. |
| `POST /voice/speech` | Send `{ "text": "...", "language": "es" }` and read SSE events with streamable audio. The text limit is 4,000 characters per synthesis request. |

Input is PCM signed 16-bit little endian, mono at 16 kHz. The current limit is one
minute per recording. Upload blocks are a transport detail. For example, a 12,000-byte
block uses about 375 ms of raw input. Each non-final block must contain between
4,800 bytes and the advertised limit, in multiples of three to avoid base64 padding.
Encode each block independently. Transcription begins after the final block arrives,
and the agent turn can continue while the client keeps its event stream open.

The turn stream sends `connected` and `waiting` while the run is active. Reopen
with `?after=N` after a disconnect, where `N` counts stored run events received.
Exclude `connected`, `waiting`, and `error` from that count. Stream failures use
an `error` frame and close. A speech stream announces `format` with `sample_rate`,
`channels` and `encoding`, then sends base64 PCM in `audio.data.audio` until
`done`. Play each block at the announced rate. On interruption, discard queued audio,
close the speech request and call the turn's stop endpoint if it is active.

The JavaScript SDK exposes the same operations through `lampson.voice({ agent, thread })`.
Use `transcribe(wav)`, `start(text)`, `events()` and `speak(text)`. The SDK
decodes speech frames to bytes and remembers the session for the next turn.
