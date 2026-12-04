# Echo 插件

让桌宠指挥家里的 Amazon Echo（Alexa）。在聊天里说「让 Echo 放点爵士乐」「叫 Echo 十分钟后提醒我喝水」，她会把意思翻成 Alexa 听得懂的话交给 Echo 去办，办完冒一句告诉你。

能做的事：

| 动作 | 例子 |
|---|---|
| 让 Echo 说一句 / 播报 | 「让 Echo 跟大家说晚饭好了」 |
| 替你对 Alexa 说一句指令 | 定时、闹钟、提醒、问天气、放广播 |
| 放音乐 | 「让 Echo 放 YOASOBI」 |
| 调音量、暂停、继续、下一首、停下 | 「Echo 小声一点」 |
| 执行 Alexa 应用里建好的例程 | 「让 Echo 执行晚安例程」 |

下单、打电话、呼叫、开门锁这类事她不会替你说。

## 先知道的几件事

- **只说日语（日本区）**：日本区的 Alexa 只懂日语，所以她交给 Echo 的话会先翻成日语，Echo 播报出来也是日语。其他区的账号同理，用那个区的语言。
- **想让 Echo 用她自己的声音说中文**：把 Echo 当蓝牙音箱连到电脑，在「朗读」页把「声音从哪里出来」选成 Echo（系统自带的语音不行，要用在线语音、GPT-SoVITS 或 VoiceStudio）。
- **非官方接口**：和亚马逊说话用的是 [aioamazondevices](https://github.com/chemelli74/aioamazondevices)（Home Assistant 官方「Alexa Devices」集成用的同一个库）。亚马逊改了接口时可能暂时用不了，升级这个库一般就好。
- **每次让她办事会多一次模型调用**：只有你在聊天里提到 Echo、Alexa、アレクサ 或音箱时才会判断，用的是「语言模型」。

## 准备 Python

要 Python 3.13 或更新。建议单独建一个虚拟环境，比如：

```
py -3.13 -m venv E:\path\to\echo-venv
E:\path\to\echo-venv\Scripts\python -m pip install -r <插件文件夹>\sidecar\requirements.txt
```

然后在设置 →「Echo」→「高级」里把 Python 填成 `E:\path\to\echo-venv\Scripts\python.exe`，点「检查 Python」。

## 登录

1. 亚马逊账号先开「两步验证」，验证码方式选「验证器 App」（Google Authenticator、Microsoft Authenticator 之类）。短信验证码不行。
2. 设置 →「Echo」里填邮箱、密码和验证器 App 里当前的 6 位数字，点登录。

密码只在登录那一次交给本机的 Python 进程，不存盘。登录后拿到的令牌用系统加密（Windows 的 DPAPI、Mac 的钥匙串）存在插件数据文件夹的 `login.bin`，不跟着同步，也不导出。退出登录会删掉它。

## 给别的插件用

```js
api.emit('echo:ask', { text: '让 Echo 十分钟后提醒我喝水' });          // 一句话，走和聊天一样的判断
api.emit('echo:do', { kind: 'speak', text: 'お疲れさまでした' });       // 直接一个动作
// kind：speak / announce / command / music / volume(level) / media(op: play|pause|stop|next|previous) / routine / info(weather|time|date|news|joke|goodmorning|goodnight|calendar)
```

## 文件

- `index.js`：插件本体（登录、聊天里判断、给别的插件的事件）
- `intent.js`：判断一句话要不要让 Echo 办、检查模型给的动作
- `page.js`：设置页
- `sidecar/echo_sidecar.py`：和亚马逊说话的 Python 进程（一行一个 JSON）
