# 语音助手插件

两个开关，可以各开各的：

- **喊她的名字唤起她**：麦克风开着，但只有本机的唤醒词模型在听，只认她的名字。听到后把接下来那句话转成文字：说「记一下……」就记进灵感本；说「别听了」关麦；说「开始 / 停止记录」开关实时记录；说「总结一下今天」读出今天的摘要；别的交给 Claude Code（或她的聊天模型）去办，回答显示在气泡里并用「朗读」插件读出来。
- **实时记录**：本机的人声检测把每句话切出来转成文字，按天存；每隔一段时间让设置里选的模型把新内容整理成「要点 / 待办 / 点子」。

也可以设一个全局快捷键，按一下直接说，不用喊名字。

## 隐私

- 录音、人声检测、唤醒词、转写都在本机的 Python 进程里做，**不存录音**，只存文字。
- 文字只在两种情况下发出去：唤醒后交给 Claude Code / 聊天模型办事，和做摘要（用设置里选的模型；想完全不出电脑就选本机的 Ollama）。
- 记录、摘要、灵感本、助手记录默认放在插件数据文件夹（不跟着同步），可以改到别的文件夹。这些是私人内容，别放进会公开的文件夹或仓库。
- 两个开关都关着、或者关了麦，Python 进程就退出，麦克风真正松开。开着的时候她头上有个小牌子：红点在记录，绿点在等你喊她，橙点闪在听你说，蓝点在办事。

## 准备模型（一次）

需要 Python 3.10 以上。建一个文件夹（下面叫 `stt`），结构是：

```
stt/
  venv/                                   Python 虚拟环境
  models/faster-whisper-large-v3/         转写模型
  kws/sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01/   唤醒词模型（中文）
  kws/silero_vad.onnx                     人声检测模型
```

```bash
python -m venv stt/venv
stt/venv/Scripts/python -m pip install faster-whisper sherpa-onnx sounddevice      # Mac / Linux 是 stt/venv/bin/python
# 转写模型（约 3GB）：https://huggingface.co/Systran/faster-whisper-large-v3 整个下载到 stt/models/faster-whisper-large-v3
# 显存小或没有 NVIDIA 显卡可以换 faster-whisper-small / medium，设置里「转写用」选 CPU
# 唤醒词模型：https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01.tar.bz2 解压到 stt/kws/
# 人声检测：https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx 放到 stt/kws/
```

然后在设置 →「语音助手」→「语音模型和麦克风」里把「模型文件夹」填成 `stt` 的完整路径。

唤醒词默认是「小克」（拼音 `x iǎo k è`）。换别的名字：`sidecar/voice_sidecar.py` 的 `--keyword` 参数，写法见唤醒词模型自带的 `keywords.txt`。

## 没有麦克风时测试

```bash
python sidecar/voice_sidecar.py --whisper-model … --vad-model … --kws-dir … --wake --record --wav 一段16k单声道.wav
```

会把事件按行打印出来。插件本身的测试：`node scripts/test-voice.js`（用假的语音进程和假的 Claude Code）。
