# Example processes

Part of [govern](../../README.md).

Two processes that a workspace wrote for its own work, kept here as examples. govern does not load them: only `dev` and
`ops` are built in ([processes/](../../processes/)). A workspace that runs one installs it.

| Process | What a lane of it makes | Manual |
|---|---|---|
| [video](video.json) | a video for a YouTube channel, from idea to published, with script, final-cut and publish gates | [video/MANUAL.md](video/MANUAL.md) |
| [infographic](infographic.json) | one sourced 4K editorial infographic, checked by its Python pipeline and approved by the owner | [infographic/MANUAL.md](infographic/MANUAL.md) |

## Installing one

A process is its JSON file and the folder beside it with the same name (its manual, prompts and schemas). Copy both into
the workspace's processes folder (`"processes"` in `govern.config.json`, or `GOVERN_PROCESSES`):

```sh
cp -r tools/govern/examples/processes/video.json tools/govern/examples/processes/video <processes folder>/
govern process list
```

A workspace that runs nothing else can instead point `"processes"` at this folder.

Each process names the workspace's own tools by a key of the config's `"paths"`, so the process file holds no path into
one workspace:

- video: `paths.filmBuild`, the film build script its `fb` command runs when the lane has a `film.json`, and
  `paths.packages`, the folder `govern publish` requires a lane's package to be filed in. A lane's language is its
  `lang` field, `en` unless `govern new --data '{"lang":"pt-BR"}'` says otherwise. The stages carry no exit conditions:
  write each one as the stage's `exit` in the workspace's copy of video.json.
- infographic: `paths.infographicPipeline`, this folder's `infographic/pipeline.py` or a copy of it. The pipeline needs
  the packages in [infographic/requirements.txt](infographic/requirements.txt) and the Python that `GOVERN_PYTHON` names
  (default `python3`); its render stage runs `SCENE_RENDER_BIN`.
