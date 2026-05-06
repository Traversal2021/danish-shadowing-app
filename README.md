# Danish Shadowing App

这是一个本地运行的丹麦语逐句影子跟读工具。

你可以把丹麦语课文拆成一句一句来听、模仿、录音、检查发音和做备注。应用默认只在本机运行，不使用数据库，不需要联网，也不会把录音上传到外部服务。

## 主要功能

- 选择 `courses/` 里的课程
- 逐句播放课程音频
- 进入一句后自动播放
- 空格键重播当前句
- 左方向键上一句，右方向键下一句
- 单按钮录音：开始录音 / 停止录音
- 录音完成后显示 audio 播放器
- 使用本地 `whisper.cpp` 做丹麦语识别
- 检查发音并显示逐词对比
- 保存每句备注和整篇备注

## 项目结构

```text
shadowing-app-danish/
├── app.py
├── requirements.txt
├── courses/
│   └── course-01/
│       ├── audio.mp3
│       ├── transcript.txt
│       ├── metadata.json
│       └── notes.json
├── static/
│   ├── index.html
│   ├── style.css
│   └── script.js
├── temp/
├── models/
└── engine/
```

课程材料放在 `courses/` 文件夹。每个课程一个子文件夹，包含音频、转写文本、课程 metadata 和备注文件。

## 录音和备注

录音只临时保存在 `temp/recordings/`，用于本次发音检查。检查完成后，服务器端临时录音会被删除；浏览器里的回放音频只保留在当前页面会话中。

备注保存在课程目录内的 `notes.json`：

- `article_note` 保存整篇备注
- `sentences` 保存每句备注

## Windows 运行

在 PowerShell 中进入丹麦语项目目录：

```powershell
cd path\to\shadowing-app-danish
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python app.py
```

如果 PowerShell 不允许激活虚拟环境，可以先运行：

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
```

然后打开浏览器访问：

```text
http://127.0.0.1:5000
```

## macOS 运行

在终端中进入丹麦语项目目录：

```bash
cd path/to/shadowing-app-danish
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python3 app.py
```

然后打开浏览器访问：

```text
http://127.0.0.1:5000
```

## 添加课程

在 `courses/` 下新建一个课程文件夹，例如：

```text
courses/course-02/
├── audio.mp3
├── transcript.txt
├── metadata.json
└── notes.json
```

`metadata.json` 示例：

```json
{
  "id": "course-02",
  "title": "Dansk shadowing lektion",
  "language": "da",
  "audio": "audio.mp3",
  "transcript": "transcript.txt"
}
```

`transcript.txt` 示例：

```text
(0:00) Spor 1, side 1.
(0:04) Udvandringen fra Danmark.
(0:08) I anden halvdel af 1800-tallet begyndte mange mennesker at udvandre fra Europa.
```

每一行都以时间开头。应用会根据这些时间点切换句子。

`notes.json` 可以先写成：

```json
{
  "article_note": "",
  "sentences": {}
}
```

## 使用 whisper.cpp

应用使用本地 `whisper.cpp` 做丹麦语识别，调用参数已经设置为：

```bash
-l da
```

如果 `engine/whisper.cpp/` 和 `models/ggml-*.bin` 已经存在，应用会自动查找它们。也可以用环境变量指定路径：

- `WHISPER_CPP_BIN`
- `WHISPER_MODEL`

需要重新准备 whisper.cpp 时，可以按下面方式构建。

### Windows

```powershell
git clone https://github.com/ggerganov/whisper.cpp engine/whisper.cpp
cmake -S engine/whisper.cpp -B engine/whisper.cpp/build
cmake --build engine/whisper.cpp/build --config Release
cd engine\whisper.cpp
.\models\download-ggml-model.cmd base
copy models\ggml-base.bin ..\..\models\
cd ..\..
python app.py
```

### macOS

```bash
git clone https://github.com/ggerganov/whisper.cpp engine/whisper.cpp
cmake -S engine/whisper.cpp -B engine/whisper.cpp/build
cmake --build engine/whisper.cpp/build --config Release
cd engine/whisper.cpp
bash ./models/download-ggml-model.sh base
cp models/ggml-base.bin ../../models/
cd ../..
python3 app.py
```

## 本地运行说明

- 应用是 Flask + HTML/CSS/JavaScript。
- 不使用数据库，课程和备注都保存在本地文件夹。
- 不联网运行；只有在重新下载 whisper.cpp 或模型时才需要联网。
- `models/`、`temp/` 和 `engine/whisper.cpp/` 是本地使用目录，默认不提交到 GitHub。
