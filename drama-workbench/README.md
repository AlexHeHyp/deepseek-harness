# Yingxu short drama studio

English | [中文](README.zh.md)

Yingxu is a personal writing and image generation plugin for DeepSeek Harness. Follow the [repository instructions](../README.md) to install dependencies and build the project, then double-click [start.bat](start.bat). You can also run this command from the repository root.

```sh
pnpm dsh web --patch drama-workbench/drama.yml --port 3082
```

Sign in through the browser that opens automatically. You can return to http://127.0.0.1:3082/ in that browser. Other browsers need the login link from the launch window. Keep the window open and press Ctrl+C to stop the service. The overlay replaces the home page on this port, disables remote pairing and uses the default model from your Web profile.

## Write the first episode

1. Load the example in the project library or create a live action, animated, motion comic, mixed or other project. Set the aspect ratio, episode count, target runtime, style and outline.
2. Add an episode in the script editor and enter a summary and script. Separate paragraphs with blank lines. Save your changes. Changing script status leaves existing shots intact.
3. Enter names, descriptions and visual details in the character and location libraries. Each name must be unique within its library. Remove shot references before deleting an entry.
4. Select an episode on the storyboard. Paragraph splitting matches registered character and location names in the text and carries the previous location forward when no location appears. Review the preview and append or replace shots. Edit framing, camera movement, duration, dialogue and references. Use the arrows to reorder shots. Update the storyboard manually after editing a script.
5. Export project text and structure as JSON or Markdown manuscript. Importing a backup creates a separate project. Deleting a project permanently deletes its local AI requests and responses too.

## AI drafts and image prompts

Configure the default model and credentials in Settings → Models in the standard DSH Web app before starting the studio. Generating a draft sends project details, characters, locations, episode summaries, the selected script and your instructions to the selected model. Review and accept drafts to change the project. Character and location suggestions only add new names. Model charges may apply. Editing and paragraph splitting also work offline.

Export image inputs for one episode from the storyboard. Cloud API export produces a generic JSON array with shot, aspect_ratio, seconds and prompt. Map fields and submit to your provider separately. For local ComfyUI, load an API workflow JSON file and enter the positive CLIPTextEncode node ID. Export produces an array of /prompt request bodies, one per shot. Only inputs.text on that node changes. Dimensions, model and sampler settings come from the template. The browser processes the template locally and includes its other fields in the download. File export alone never submits jobs.

## MiniMax China

Configure the `minimax-cn` provider in the DSH Web profile and save the API key as `MINIMAX_CN_API_KEY` in the host credential store. The studio reads the same credential for images and video. It sends only a configuration indicator to the browser.

- Choose a writing model in 创作模型 when requesting a draft. The list starts with the Web default and includes the configured Zhipu and MiniMax China models.
- For pictures, select MiniMax in 画面工坊 → 绘图设置. H3 Image and H3 Image Highspeed use the project aspect ratio and accept up to 16 reference PNGs.
- For video, select MiniMax in 视频素材 → 视频设置. H3 uses the selected first frame to generate 4–15 seconds of silent video at 768P or 2K.

Writing uses the Web default, which you can set to Zhipu GLM-5.3 in Settings → Models. With a MiniMax key configured, cloud projects default to H3 Image for pictures and H3 for video. Local projects default to ComfyUI. You can switch each model independently until you leave the project or reload the page. Check [M Plan model access](https://platform.minimax.cn/docs/m-plan/intro) before sending prompts and references. Generation may consume quota or credits.

## Generate and select pictures

1. Open 画面工坊 → 绘图设置. To use [Volcengine Ark Seedream](https://docs.volcengine.com/docs/ark/seedream-5-5?lang=zh), enter an Ark API key and an enabled model or endpoint ID. Alternatively, set `ARK_API_KEY` and optionally `DSH_SEEDREAM_MODEL` before starting. The default model is `doubao-seedream-5-5-261028`. The studio sends up to ten reference PNGs to Ark in Beijing. Settings entered in the browser apply to the open project until reload or exit. The database and JSON exports exclude keys.
2. Generate portraits and location references or upload PNG, JPEG or WebP files up to 5 MiB each. In 图片版本 choose 设为基准图. New candidates leave your selection intact. Link the cast and location to each shot.
3. Select 批量生图 on the storyboard, then review up to 100 shots and their prompts. 严格匹配 requires a picture for each linked character and location. 使用已选基准图 skips missing pictures. 仅用文字 sends no images. References help retain appearance but results can vary. Changing a reference flags shots that used the previous version.
4. Submit to send prompts and selected references to the chosen provider, one job at a time. Cloud charges may apply. Remove queued jobs before dispatch. Stopping a running job stops local waiting only. Check the provider before retrying interrupted jobs. The studio never retries automatically. Open 图片版本 to compare, download or select results. Deleting an item or replacing shots removes their pictures.

For local [ComfyUI](https://docs.comfy.org/development/comfyui-server/comms_routes), start the server at `http://127.0.0.1:8188` or set `DSH_COMFY_URL` to its loopback address. Basic mode reads installed checkpoints and runs a standard SD or SDXL text workflow. To use pictures, load a trusted API workflow in custom mode. Enter numeric IDs for the positive CLIPTextEncode, the SaveImage or PreviewImage output and the LoadImage nodes in preview order, cast first and location last. All must connect to the output. Group shots by reference count to match the workflow. ComfyUI can retain uploaded inputs and outputs separately.

The optional OpenAI Images compatible mode uses `/images/generations` for text and `/images/edits` for references. It accepts b64_json or a same-origin URL. Configure `DSH_IMAGE_BASE_URL`, `DSH_IMAGE_MODEL` and `DSH_IMAGE_API_KEY` before startup or use the settings dialog. The host sends environment keys only to the corresponding configured service.

## Animate storyboard shots

Choose 选用此图 in a shot's 图片版本, then open 视频素材 → 视频设置. For [Seedance 2.0](https://docs.volcengine.com/docs/ark/seedance-2-0?lang=zh), enter an Ark key or reuse the current Seedream key or `ARK_API_KEY`. Override the model or endpoint ID in the dialog or set `DSH_SEEDANCE_MODEL` before launch. The default is `doubao-seedance-2-0-260128`. Each request sends one selected PNG as the first frame and the reviewed prompt to Ark. Output is silent and uses the project ratio. Input sides must measure 300–6000 pixels and width divided by height must be 0.4–2.5. Check [Ark input restrictions](https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh) before submitting real faces.

For local generation, import a trusted ComfyUI API workflow with numeric node IDs. Verify the single LoadImage, positive CLIPTextEncode and SaveVideo or VHS_VideoCombine output IDs. All must connect to the selected output. Configure the workflow to produce MP4 or WebM. Frame rate, duration, dimensions and sound come from the workflow. Check for paid nodes before submitting.

Use 图生视频 for one shot or 批量生成视频 for up to 100 in the selected episode. Review the prompt, first frame and duration. Seedance defaults to the shot length limited to 4–15 seconds, adjustable per shot without changing the script. Jobs run serially and may incur charges. Removing queued jobs prevents submission. Stopping active jobs stops local waiting only. After interruption, use 查询原任务 in 视频版本 when an ID exists to retrieve the original result without resubmission. Check the provider if the ID is missing. [Ark download links expire](https://docs.volcengine.com/docs/ark/get-video-generation-task-api?lang=zh).

Open 视频版本 to import, play, download, select or delete a take. Each MP4 or WebM file is limited to 128 MiB. Preview requires browser codec support. New takes preserve earlier selections. Changing a first frame flags takes generated from an older picture. Removing a shot also deletes all its video versions.

## Finish an episode or series

Open 后期制作. Use FFmpeg with libx264, AAC, libmp3lame and libass. Set `DSH_FFMPEG` to the executable path before launch or put it on PATH. On Windows the studio also detects the FFmpeg 7.1 binary from `python -m pip install --no-deps --target "%LOCALAPPDATA%\Yingxu\tools" imageio-ffmpeg==0.6.0`. Restart the studio after installing tools or Windows speech packs.

1. Write each line of dialogue on its own line with a speaker followed by a colon. Unmarked lines use the narrator. The timeline follows storyboard order and duration. Edit a shot to adjust the script or timing. Speakers and character counts determine subtitle cues. Download the current episode as SRT, or download the subtitle snapshot for a previous export.
2. Choose 角色音色 to assign, audition and adjust voices. Windows voices run locally by default. [Doubao speech](https://docs.volcengine.com/docs/doubao-voice/unidirectional-streaming-text-to-speech-http?lang=zh) requires a compatible 2.0 speaker ID and a separate speech API key in 成片设置 or `DSH_TTS_API_KEY`. Cloud previews and exports send only those speakers’ lines to the service and may incur charges. The project caches recordings by voice and text. Keys entered on the page disappear when you reload or leave the project. Generate a standalone M4A dialogue track without selecting videos. Long lines speed up to fit. If a line cannot fit, extend the shot or shorten the text.
3. In 音乐与音效 import MP3, WAV or FLAC files you have permission to use, up to 50 MiB each. The studio stores MP3 copies. Set one looping music track per episode and place effects relative to shot starts. Offsets use seconds. Tracks stop at episode boundaries. Adjust voice, track and original video levels separately.
4. Select a video for every shot. In 成片设置 choose 720p or 1080p, original sound, dubbing, burned subtitles and speaker labels. Original sound defaults to zero. Export the current episode or all episodes together. Every included episode needs shots. The studio trims or holds the last frame to match each shot, fits the project aspect ratio and exports H.264 with stereo AAC at 24 fps. One job runs at a time, with limits of 5,000 shots, four hours of output and six hours of processing. Keep the host running and allow disk space for intermediate files. In 导出记录 preview, download or remove exports. Restart interrupted jobs manually.

Choose 对比成片 in the project library to review two MP4 exports side by side. Playback and seeking share the shorter timeline. Select 听 A 版 or 听 B 版 to switch soundtracks. Bookmark the comparison URL to reopen the same pair on this workbench.

## Voice direction and lip sync

The project library counts ready pictures, video versions and exports. Use 查看成片与配音 on the project card to open its export history. Each project page has a shareable local link that requires a signed-in browser.

1. In 后期制作 → 角色音色 select MiniMax for a speaker, choose Speech 2.8 HD or Turbo, enter a voice ID and audition the delivery. Saving binds that voice to the speaker throughout the project. [MiniMax speech synthesis](https://platform.minimax.cn/docs/api-reference/speech-t2a-http) uses the host MiniMax China key. The cache distinguishes model, voice, emotion and text.
2. In 时间轴 → 语气与口型 select one visible speaker per shot. Override the emotion for that shot if needed. Enable 合成配音 in 成片设置 and mute imported dialogue to avoid doubled voices. Use automatic detection for one front-facing speaker or click both mouth corners on the first frame. Changing takes requires marking the mouth again. Keep sync off for offscreen voices and cuts within a shot.
3. During movie export, local tracking adjusts mouth opening and rounding from the fitted speech signal. This approximates speech rhythm and does not predict individual phonemes. Each affected shot can last up to 60 seconds. A tracking failure stops the export and leaves the existing clips and masters intact.
4. 自动剪辑优化 reserves pauses around short lines, ducks background music under synthesized speech, crops small aspect differences under 6% and fades the opening and ending. Shot lengths stay fixed.

For local sync, set `DSH_LIP_PYTHON` to an interpreter with NumPy, OpenCV with FFV1 and MediaPipe Tasks (default on Windows `D:/pyvenv/python312/Scripts/python.exe`). Set `DSH_FACE_MODEL` to the [Face Landmarker model](https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task). The Windows default is `%LOCALAPPDATA%/Yingxu/tools/face_landmarker.task`. Restart after changing environment variables. Other exports work without these dependencies.

## Storage and verification

The host stores projects, AI requests and responses, images, video files, voice settings, recordings, mixes, exports, selections and jobs in `$DSH_HOME/drama-workbench/studio.sqlite`, under `.dsh` in your home directory by default. JSON backups contain project content only. Stop the service before copying the database for a full backup. JSON request bodies are limited to 8 MiB. On a save conflict, copy your edits before refreshing and merging manually. All authenticated owners on this host share the personal space. The database partitions data by owner namespace. Account management and collaboration permissions are not implemented.

Run `node --test drama-workbench/store.test.mjs drama-workbench/images.test.mjs drama-workbench/web.test.mjs drama-workbench/production.test.mjs` from the repository root. The tests use temporary databases and a local mock model to check version conflicts, references, exports, authentication, draft generation, database upgrades, image and video requests, cancellation, result retrieval video seeking, dialogue timing and audio mixing. The encoder test skips if FFmpeg is missing.
