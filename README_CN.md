# Hardwire

[English](README.md) | 简体中文

**说出你想做的硬件。你已经在用的 AI 智能体会挑选元器件、完成 3D 连线、编写固件并烧录，直到运行正常。**
既可以在你的实体开发板上运行，也可以直接在浏览器页面中的虚拟开发板上运行。免费、开源，完全运行在你自己的电脑上。

本项目没有任何虚拟货币或代币。任何借用本项目名称或链接到此处的代币均与我们无关。

[安装](#安装) · [因果逻辑分析仪](#因果逻辑分析仪) · [准备工作](#准备工作) · [开发板](#开发板) · [更多功能](#更多功能) · [项目示例](examples/README.md) · [工作原理](docs/ARCHITECTURE.md)

<img src="docs/hardwire.png" width="100%" alt="Hardwire 本地运行界面：左侧是对话区，智能体仅凭一句话规划、编写并自检了一个植物缺水提醒器；右侧是完整的 3D 电路视图，包含 Seeed XIAO ESP32-S3、电容式土壤湿度传感器、圆形彩屏、蜂鸣器、按键、面包板和 17 根导线。">

- **用手头现有的元器件来做。** 把订单、收据、电子表格和桌面照片直接扔进对话，它就知道你抽屉里有什么。你不清楚的尺寸，它也会[自己去查](#用手头现有的元器件来做)。
- **从原理图到面包板。** 把 KiCad 或 LTspice 原理图拖到页面上，或者把手绘图的照片交给智能体，每个引脚和每根导线都会分到一个孔。Hardwire 会把摆好的面包板[与原理图逐个网络比对](#kicad-与-ltspice)。
- **没有开发板也能开始。** 虚拟 Arduino、Pico 和 ESP32 开发板运行与实体板完全相同的固件镜像，自带屏幕、旋钮、传感器和声音。其中三种 ESP32 还支持页面内虚拟 Wi-Fi，不需要无线射频也不联网。
- **因果逻辑分析仪。** 读取虚拟开发板引脚上的 I2C、SPI、串口和 PWM 信号。当某个器件没有应答时，它会从导线上的故障一路追溯到[你自己代码中发起调用的那一行](#因果逻辑分析仪)。
- **动手前先测电路。** 虚拟开发板运行时，3D 视图会显示导线电压和流经 LED 的毫安数，过流时会及时发出警告。[真实电路里的那些坑](#真实电路里的那些坑)这里也有：让芯片无法启动的引脚、缺失的上拉电阻、把供电电压拉低的电机。
- **一路做到成品。** *Build steps* 会在 3D 视图中逐个元件、逐根导线地带你组装；*Check my build* 让智能体把你拍的面包板照片与这一步对照。自动生成可打印的组装指南、KiCad 原理图、缺件采购清单，以及贴合器件尺寸的外壳，一键在切片软件中打开。智能体还可以[自行检查外壳](#由智能体检查的外壳)。
- **一个文件就能分享。** 组装指南里的 *Share* 会把 3D 视图、全部步骤和元件清单存成[一个 .html 文件](#分享你的作品)。任何浏览器都能打开，不需要 Hardwire，也不需要联网。对方如果装了 Hardwire，把文件拖进去就能接着做。
- **腾不出手时，直接开口说。** 点击输入框里的电话按钮就能开始说话。[任意语音都能搭配任意智能体](#语音通话)，使用 Chrome 自带的语音则不需要密钥。
- **工作途中也能改主意。** 再发一条消息，智能体就会[把它接进来](#工作途中改变方向)，不用从头再来。正在写入开发板的内容总会先写完。
- **在你自己的智能体里使用。** Claude Code、Codex、Cursor、Grok Build 和 VS Code 都可以[通过 MCP](#通过-mcp-在你自己的智能体中使用) 使用它的工具，开不开页面都行。
- **随时手动接管。** 每一步过程都清晰可见，页面上的按钮可以手动完成与智能体相同的操作。

**Hardwire 目前处于 Alpha 阶段。** [状态表](docs/ARCHITECTURE.md#status)严格区分了实体开发板实测与模拟器运行结果。部分功能可能仍会出现问题，欢迎反馈以便我们逐一修复：[提交 Issue](https://github.com/Keven-Crick/hardwire/issues)，或在 X 上 @ 我 [@keven_ink](https://x.com/keven_ink)（最好附上截图）。

## 用手头现有的元器件来做

![包含两张照片和三个文件的对话，用户输入：“这里是我手头零散堆着的所有东西：一份订单、箱子清单、一封邮件、一张收据和一张开发板照片。”旁边是硬件浏览器（Hardware Explorer），自动整理出 33 条器件记录及配图。](docs/parts.png)

把你手头关于元器件的一切资料一次性扔进对话：PDF 订单、抽屉库存表格、网店发货邮件、收据照片、桌上开发板照片，以及你记得的零散信息。智能体会把它们整理进**硬件浏览器（Hardware Explorer）**：器件型号、数量、放在哪个盒子里，以及哪些已经损坏。

从那之后，每一个新建的智能体会话都知道你拥有哪些元器件、该去哪里查找。只要说一句“用我现有的东西给厨房做点好玩的”，它就会优先按你抽屉里的零件来规划。组装指南会标出你已有的器件，缺少的部分自动汇总为采购清单。

它支持直接读取 PDF、Excel、Numbers、Word、CSV、网页、邮件和纯文本，即使不开智能体也能用：把文件拖到硬件浏览器上勾选确认即可。照片和扫描件则需要具备视觉能力的智能体。你可以搜索库存（如 `oled i2c`、`box 3`）、打印清单，或导出为 CSV、Markdown 或网页。

**到底有多大？** 在请你动手测量之前，智能体会先自己去查：商品页面、数据手册，以及商品图片里的尺寸图。每个尺寸都会随器件一起保存，并注明来源；如果两个来源互相矛盾，两个都会保留。遇到不允许程序访问的商城，它会直接告诉你。

如果哪里都查不到，可以点击硬件浏览器里的网格按钮，打印一张 A4 或 US Letter 大小的工作垫。把零件放在上面拍照，照片里就能看出它的大致尺寸。

可以用 [examples/what-i-own](examples/what-i-own) 里的一堆示例文件亲自试试。

## 一句话与四个智能体

> I keep forgetting to water my plant. Make me something cute that tells me when it's thirsty.
> （我老是忘记给植物浇水。帮我做一个可爱的小玩意，在它口渴时提醒我。）

我们只给了这一句话。下面就是四个智能体在 Hardwire 3D 视图中各自做出的作品：

<img src="docs/hardwire.gif" width="100%" alt="深色桌面上摆着四个装在透明外壳里的植物缺水提醒器，分别由 Codex、Claude、Antigravity 和 Grok Build 仅凭一句话独立完成。一开始它们的表情都很开心，随后土壤变干，四个小家伙都显露出口渴的表情。">

每个智能体都独立挑选了器件、规划了连线、编写了程序，并在虚拟 XIAO ESP32-S3 上完成了测试，全部在几分钟内完成。

![四块并排的屏幕，每块都显示着一株需要浇水的小植物。Codex 中的 GPT-6.2 Sol：一株垂着叶子的小盆栽嫩芽，写着“I'm thirsty!”；Claude 中的 Claude Opus 5.6：带着悲伤表情、流着眼泪、叶子泛黄的花盆，写着“Water me!”；Antigravity 中的 Gemini 4 Neon：头顶嫩芽、流泪的圆脸，写着“WATER ME!”；Grok Build 中的 Grok 4.7：琥珀色天空下垂着叶子的难过花盆，写着“thirsty!”。](docs/four-plants.png)

| 智能体 | 作品 | 土壤变干时的表现 |
|---|---|---|
| **GPT-6.2 Sol**（Codex） | Sprout Scout，小彩屏上的盆栽嫩芽 | 叶片低垂，并提示 "I'm thirsty!" |
| **Claude Opus 5.6**（Claude） | Plant buddy，圆形屏幕上的嫩芽，按键可查看剩余水分 | 叶片变褐、流下一滴眼泪，每两小时播放一段委屈的小曲 |
| **Gemini 4 Neon**（Antigravity） | Sprout，头顶小草的圆脸，按键可以抚摸它 | 喊出 "WATER ME!" 并每 15 秒叫一声，直到你按一下摸摸它 |
| **Grok 4.7**（Grok Build） | Thirsty plant buddy，圆形屏幕上带表情的花盆 | 叶片低垂，背景变成琥珀色，每 7 秒提示一次 |

它们还会自己查看屏幕截图来改进视觉效果。Opus 截下口渴嫩芽的画面后写道：“难过的表情没问题，但枯萎的叶子看起来像一颗核桃，我重新画让它们自然垂下来。”Grok 发现自己画的撇嘴“看起来倒像一个小小的微笑”，于是主动重绘了表情。

<img src="docs/walnut.png" width="500" alt="两张圆形屏幕对比图，画的是同一个难过的花盆。左边图里的叶子缩成一团褐色块，看起来像核桃；右边图里改为从茎上自然垂下的两片褐色叶子。">

这四个完整程序及其连线方案都放在 [examples/thirsty-plant](examples/thirsty-plant)。

## 因果逻辑分析仪

屏幕一直是黑的，程序却没有任何报错。点击虚拟开发板上方的 *Logic*，就能看到导线上发生了什么，以及背后是你代码里的哪一行：

![虚拟 XIAO ESP32-S3 的 Logic 面板，显示一条 I2C 总线的两根导线。传感器应答之后，地址 0x3D 被反复呼叫，每次都标为红色：“0x3D WRITE NACK，src/telemetry.cpp:28”。下方列表的第一项是“0x3D WRITE NACK，12 次，src/telemetry.cpp:28 via i2c_ll.h:640”，最后一行写着“Error from src/telemetry.cpp:28 via i2c_ll.h:640”。](docs/causal-logic.png)

这是一个由 Hardwire 编译、并烧录到虚拟 XIAO ESP32-S3 上的真实程序。传感器有应答，随后程序连续十二次呼叫 `0x3D`，却没有任何器件应答。直接操作总线的是 `i2c_ll.h` 的第 640 行，它深藏在乐鑫的驱动里。于是 Hardwire 沿着调用关系往回追，一直找到项目里引出这次调用的那一行：`src/telemetry.cpp:28`，内容是 `oled.display();`。而在连线方案中，这块屏幕的地址是 `0x3C`。

- **能读取什么：** 最多 8 个引脚、最长 2 秒的 I2C、SPI、串口或 PWM 信号，也支持同时测量多路 20 kHz PWM。可以缩放波形、点击两处测量时差，并将结果导出为 `.vcd` 文件，供专业波形查看器使用。
- **从导线到源码：** 只要程序编译时保留了 `.elf` 文件，程序自己在总线上的操作（例如收到 NACK 的那次呼叫）都能对应到函数名和源码行号，支持 Uno、Nano 与 Mega，ESP32、S3、C3 与 C6，以及 Pico 与 Pico 2。CH32X035 目前只支持由程序直接翻转的引脚，因为它的硬件 I2C、SPI 和串口单元尚未纳入分析仪。
- **追溯到你自己的代码行：** 上述开发板中，除 Uno、Nano、Mega 和 Pico 2 的 RISC-V 内核外都支持。如果是中断或库自身的任务触发的，Hardwire 会说明找不到属于你的代码行，而不是随便猜一个。器件为什么没有应答，则留给你或你的智能体去查明。
- **智能体同样可以使用，** 例如查看传感器是否应答，以及是哪一行代码发起了写入。传入 `vcd: true` 或项目内的相对 `.vcd` 路径，还能把原始边沿保存到项目目录。

它监听的是虚拟开发板，而不是真实引脚。从 I2C NACK 跳转到对应源码行这一灵感来自 [@ullnorse](https://x.com/ullnorse) 的 [jumperwire.dev](https://jumperwire.dev)，在此致谢！

## 安装

如果已经装有 [uv](https://docs.astral.sh/uv/getting-started/installation/)，在 macOS、Linux 和 Windows 上都只需一行命令：

```sh
uv tool install https://github.com/Keven-Crick/hardwire/archive/refs/heads/main.tar.gz
```

打开一个新的终端并启动，程序会自动在浏览器中打开：

```sh
hardwire
```

如果终端找不到这个命令，运行一次 `uv tool update-shell`，再打开一个新的终端。

**还没有 uv？** 那就下载安装脚本，需要的话先看一遍内容，然后运行它。脚本会先装好 uv，uv 也会带上版本足够新的 Python。

macOS 和 Linux：

```sh
curl -LsSfO https://raw.githubusercontent.com/Keven-Crick/hardwire/main/install.sh
sh install.sh
```

如果系统没有预装 `curl`（例如刚装好的 Ubuntu），可以用 `wget https://raw.githubusercontent.com/Keven-Crick/hardwire/main/install.sh` 下载。

Windows（在 PowerShell 中运行）：

```powershell
Invoke-WebRequest https://raw.githubusercontent.com/Keven-Crick/hardwire/main/install.ps1 -OutFile install.ps1 -UseBasicParsing
powershell -ExecutionPolicy ByPass -File install.ps1
```

所有文件都会安装到你的用户主目录中，无需 `sudo`。有新版本时，可以直接点击页面上的更新按钮，或在终端执行 `hardwire update`。卸载命令为 `uv tool uninstall hardwire`，你的对话记录和设置会保留在 `~/.hardwire`。

### 或者直接从仓库副本运行

只要有 Python 3.11 或更新版本，就什么都不用安装：

```sh
git clone https://github.com/Keven-Crick/hardwire.git
cd hardwire
python3 -m hardwire
```

在 Windows 上请把 `python3` 换成 `python`；使用 USB 串口还需要运行 `python -m pip install pyserial`。

### 在 Linux 上使用系统托盘应用

如果更习惯点图标启动，可以从[最新 Release](https://github.com/Keven-Crick/hardwire/releases/latest) 下载 `.AppImage`：PC 选择 `amd64`，ARM 设备选择 `aarch64`。要校验下载的文件，把同一页面上的 `SHA256SUMS` 也下载下来，然后运行 `sha256sum -c --ignore-missing SHA256SUMS`。用 `chmod +x` 赋予可执行权限后直接打开。托盘图标负责安装 Hardwire、启动服务、打开浏览器页面以及保持版本更新。

该托盘应用仅支持 Linux。macOS 和 Windows 请使用其他安装方式。源码位于 [tray/](tray)。

### 或者直接让智能体帮你装好

把下面这段话粘贴到任何能在你电脑上使用终端的智能体里，它会自动安装 Hardwire、检查你的开发板，并安装所需工具链：

```text
Install and set up Hardwire on this computer for me.
Read https://raw.githubusercontent.com/Keven-Crick/hardwire/main/SETUP_WITH_AGENT.md and follow it.
```

### 在树莓派或其他无头主机上运行

从你自己的电脑用 `ssh -L 8765:127.0.0.1:8765 user@pi` 登录，在远端运行 `hardwire --no-open`，然后把终端打印出的链接粘贴到你本地电脑的浏览器中打开。两侧端口必须一致，因为 Hardwire 会校验 `Host` 请求头，只响应自身监听的地址。如果 8765 已被占用，两侧同时换成另一个端口即可：`ssh -L 8770:127.0.0.1:8770 user@pi` 和 `hardwire --no-open --port 8770`。

### 通过 MCP 在你自己的智能体中使用

你已经在用 Claude Code、Codex、Cursor、Grok Build 或 VS Code？`hardwire mcp` 可以把 Hardwire 的工具交给那里的智能体：

```sh
claude mcp add hardwire -- hardwire mcp
```

它可以编译、烧录、读取串口并调试你的开发板，规划连线，还能拿到连线、3D 模型和元器件的图片来查看。不需要打开页面；如果页面开着，上面会显示智能体正在做什么。开发板接在另一台电脑上时：`claude mcp add bench -- ssh bench hardwire mcp`。各个程序的配置方法，以及使用令牌的 HTTP 方式，请见 [docs/MCP.md](docs/MCP.md)（英文）。

### 可以让它做什么

一句话就够了，正如[上方示例](#一句话与四个智能体)所示。如果手头没有实体硬件，可以先试试[六个小项目](examples/README.md)，每个都附带原始提示词、连线方案和程序代码：贪吃蛇游戏、摩尔斯电码练习器、绘图小玩具等。

如果想看更复杂的作品，可以看看 [examples/pocket-synth](examples/pocket-synth)。Codex 仅凭一条指令就在虚拟 Pico 2 上做出了一台袖珍合成器，带旋钮、按键、小屏幕波形显示和定制外壳，而且你可以直接在浏览器页面里听到声音。

## 准备工作

**一个 AI 智能体**，三类任选其一：

| 类型 | 支持项 |
|---|---|
| 你已经在用的 CLI 工具 | Codex、Claude、Antigravity 或 Grok Build，沿用各自原有的登录状态 |
| API 密钥 | OpenAI、Anthropic、Google、xAI、OpenRouter、DeepSeek 或 Qwen（阿里云百炼 / Alibaba Cloud Bailian） |
| 本地模型 | Ollama、LM Studio，或任意兼容 OpenAI 接口的本地服务。请将上下文长度设为 32,000 token 或更高（无独立显卡时 Ollama 默认仅 4,096） |

Codex 和 Claude 还需要一个来自 npm 的轻量适配器，要求 [Node.js](https://nodejs.org) 22 或更新版本，同样直接复用你终端里已有的登录状态：

```sh
npm install -g @agentclientprotocol/codex-acp          # 用于 Codex
npm install -g @agentclientprotocol/claude-agent-acp   # 用于 Claude
```

**想要零成本体验**，可以选择以下任意方式。API 密钥在页面右上角 *Settings*（设置）的智能体列表中填入：

- **Google Gemini：** 前往 [aistudio.google.com/apikey](https://aistudio.google.com/apikey) 创建密钥，并在[定价表](https://ai.google.dev/gemini-api/docs/pricing)中选择免费额度内的模型。
- **OpenRouter：** 前往 [openrouter.ai/keys](https://openrouter.ai/keys) 创建密钥，名称带 `(free)` 的免费模型会排在列表最前。免费额度为每分钟 20 次、每天 50 次请求；充值 10 美元余额后可提升至每天 1,000 次。智能体每执行一步算一次请求。
- **本地运行模型**（Ollama 或 LM Studio）：不需要密钥、没有调用上限，所有内容都留在你的本机。所选模型必须支持工具调用（tool calling）。

**DeepSeek 与 Qwen（阿里云百炼）：** 在 *Settings* 中分别填入来自 [platform.deepseek.com/api_keys](https://platform.deepseek.com/api_keys) 或 [bailian.console.aliyun.com](https://bailian.console.aliyun.com/) 的 API 密钥即可。Qwen 默认使用中国大陆接入点（`https://dashscope.aliyuncs.com/compatible-mode/v1`）；中国大陆以外地区的用户可在 Qwen 这一行点击 *Address*，切换为国际接入点 `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`。需要说明的是，这两个预设目前通过本地脚本化 OpenAI 兼容模拟服务器完成测试验证，尚未在实时付费 API 密钥上实测。

**一套面向你开发板的编译工具。** 对大多数开发板而言，装好 [arduino-cli](https://arduino.github.io/arduino-cli/latest/installation/) 及对应的开发板 Core 即可；PlatformIO、ESP-IDF 和 Pico SDK 也同样支持。如果缺少工具链，具备终端权限的智能体（如 Codex 或 Claude）会在需要时自动为当前用户安装，无需 `sudo`（Windows 安装器会请求管理员权限）。ESP32 的 Arduino Core 体积较大，下载约 2 GB、解包占磁盘约 9 GB。在 Apple Silicon Mac 上编译 Uno、Nano 和 Mega 时，还需要安装 Apple Rosetta。

**现代浏览器：** Chrome、Edge、Firefox 或 Safari。

**按需选配：**

- **切片软件（用于 3D 打印外壳）：** 一键在 OrcaSlicer、Bambu Studio、PrusaSlicer、Cura 或 SuperSlicer 中打开外壳模型，壁厚和公差会根据你在 *My Bench* 中填写的打印机、喷嘴与耗材自动计算。目前尚未做过实物打印验证，打印前请先用卡尺复核器件尺寸。
- **[REA](https://github.com/morluto/rea)（用于固件逆向分析）：** 可查看分区、寄存器、符号表，搭配 Ghidra 等反编译器还能输出可读代码。通过 `npm i -g rea-agents` 安装。它的工具能读取当前用户有权限读取的任意文件，可在 Settings 中随时关闭。
- **需要支架、壁挂件或自定义外壳时**，可以试试 [Sculta](https://github.com/wrong-nebula/sculta)。下载体积很小，且 `sculta-mcp` 即使在没有终端的环境里也能运行。如果有终端，智能体还可以通过 uv 调用 [build123d](https://github.com/gumyr/build123d) 或使用 [OpenSCAD](https://openscad.org)。只需要普通贴合盒体时，直接在 3D 视图打开 Enclosure 即可，也可以交给智能体：它能查看、检查并保存外壳。无需安装额外软件。
- **手头已有元器件的 3D 模型？** 把二进制或 ASCII 格式的 `.stl` 文件放到项目目录中，并在 `wiring.json` 对应器件下加上 `"model": "part.stl"`（单位毫米，Z 轴朝上）。3D 视图会按真实尺寸显示，Enclosure 也会为它留出空间。可以使用 Adafruit（MIT）、M5Stack（MIT）、Waveshare（Apache-2.0）或社区开源的 STEP/STL 库。使用前请核对文件许可证，打印前务必用卡尺确认关键尺寸。
- **需要仿真未内置的 I2C 传感器，或估算电池续航？** 在 `wiring.json` 的 `module` 项上添加 `address` 和 `"sim": "sim/my-sensor.js"`，即可在任意虚拟开发板上运行项目本地的 ES 模块（支持多字节命令、CRC/帧格式应答和实时滑块）；还可以补充可选的 `avg_ma`、`sleep_ma`、`duty` 以及顶层 `"battery": {"mah": 2000}` 来计算平均电流和估算续航。（安全提示：自制的一氧化碳传感器不能替代经过认证的一氧化碳报警器。）

运行 `hardwire --check` 可查看本机已就绪的工具以及缺失项的安装方法。

Hardwire 完全在本地运行，仅连接到你在自己电脑上配置的 CLI 工具、API 密钥或本地模型；选择使用服务商的 CLI 还是 API 密钥完全由你在相应服务条款下自行决定。

## 开发板

### 你的第一块开发板

刚开始不需要买任何硬件：先在 Hardwire 的浏览器页面里试试任意一块虚拟开发板。等你真的想在桌上放一块实体板时，可以参考以下几款（以下为大致参考价，无返佣链接；实际价格因店铺与地区而异）：

- **免接线直接上手（约 28 美元加运费）：** **Waveshare ESP32-S3-Touch-AMOLED-1.8**。板载 1.8 英寸触摸 AMOLED 屏幕、电池接口、扬声器、麦克风和运动传感器；既能在浏览器里仿真（`sim:waveshare-s3-amoled-1-8`），也在实体板上完整走通了 Hardwire 全流程（`probe`、`dump`、`flash`、`monitor`、`restore`）。
- **高性价比入门（约 5 到 16 美元）：** 乐鑫官方 **ESP32-S3-DevKitC-1** 约 16 美元（如果想玩屏幕或音频，建议选 8 MB Flash + 8 MB PSRAM 版本），第三方 ESP32-S3 或经典 **ESP32-WROOM-32** 开发板约 5 到 10 美元（例如 AITRIP ESP32-WROOM-32，已在 Hardwire 上完成端到端实机验证）。这两类同样支持 Hardwire 页面虚拟屏幕。
- **自带屏幕与键盘的掌上板（约 21 到 30 美元）：** **M5Stack Cardputer-Adv**（当前约 29.90 美元在售款，采用 `TCA8418` I2C 键盘，`sim:m5stack-cardputer-adv`）或初版 **M5Stack Cardputer（M5StampS3）**（店铺常标注为停产/EOL，采用 `74HC138` 矩阵键盘，`sim:m5stack-cardputer`）。两款现均可在 Hardwire 浏览器虚拟屏幕中运行 240x135 屏幕和 56 键键盘（目前仅在虚拟环境验证，我们暂未在实体 Cardputer 或 Cardputer-Adv 上实测；Cardputer-Adv 的 `ES8311` 音频编解码器与 `BMI270` 运动传感器暂不仿真）。
- **接收卫星信号（约 5 到 6 美元）：** **Seeed Studio XIAO ESP32-C6**。支持 Hardwire 虚拟屏幕（`sim:xiao-esp32-c6`，不仿真无线射频），也是 [ESP32 Space Observatory](https://github.com/Keven-Crick/esp32-space-observatory#what-you-need) 的推荐开发板。卫星直连仅在当地移动运营商提供 Direct to Cell 服务的地区可用，购买前请先[查看你所在国家或地区的覆盖情况](https://github.com/Keven-Crick/esp32-space-observatory#can-i-hear-satellites-where-i-live)。

你还需要一根支持数据传输的 USB 线（不要用纯充电线）。如果买的是普通裸板开发板，建议再配一块面包板、杜邦线和一两个外设，比如 BME280 传感器或小块 SSD1306 OLED 屏幕（这两款在 Hardwire 里也都有虚拟版）。如果开发板和传感器都带 Qwiic 或 STEMMA QT 接口，就不需要面包板：用一根线把它们一个接一个连起来就行。

| 开发板 / 芯片家族 | 实体板支持 | 虚拟板支持 |
|---|---|---|
| Arduino Uno、Nano、Mega | 支持 | 浏览器页面内运行，支持屏幕、按键、LED 和传感器 |
| Raspberry Pi Pico、Pico 2、Pico W、Pico 2 W；XIAO RP2040 与 RP2350、Waveshare RP2040-Zero、Adafruit Feather RP2040、Arduino Nano RP2040 Connect | 支持 | 浏览器页面内运行，支持屏幕、按键、LED、传感器、扬声器和麦克风；无 Wi-Fi 与蓝牙 |
| ESP32-S3、C3（含 ESP32-C3 SuperMini） | 支持 | 浏览器页面内运行，支持屏幕、按键、LED、传感器、VL53L0X 激光测距传感器、DRV8833 电机驱动、N20 直流电机、扬声器、麦克风和[页面内虚拟 Wi-Fi](#无需射频的虚拟-wi-fi)；无蓝牙 |
| ESP32-C6（DevKitC-1、XIAO ESP32-C6、Waveshare C6 LCD 1.47） | 支持 | 浏览器页面内运行，支持屏幕、按键、LED、传感器、原生 USB 串口、MNA 模拟电路和逻辑分析仪；不支持 Wi-Fi、蓝牙、Thread、Zigbee、I2S 与 MCPWM |
| ESP32（含 ESP32-CAM） | 支持 | 浏览器页面内运行，支持屏幕、按键、LED、传感器和页面内虚拟 Wi-Fi；无音频、蓝牙与摄像头 |
| XIAO CH32X035 | 支持 | 浏览器页面内运行，支持屏幕、按键、LED 和传感器；无 USB，因此串口位于 D6 和 D7 |
| ESP32-C5、C61、H2、P4 | 支持 | 处理器与串口输出，通过 [QEMU](https://github.com/espressif/qemu/releases) 运行 |
| STM32F4 Discovery | 支持 | 处理器与串口输出，通过 [Renode](https://renode.io) 运行 |
| ESP32-S2、S31、C2、H4、ESP8266、Leonardo、Nano Every、SAMD21、Uno R4 与 Nano R4、STM32F1/F4/G4/L4/H7 与 WB07、micro:bit V2、nRF52840、nRF5340、nRF54L15、Teensy 3 与 4、CH32V | 支持 | 暂不支持 |
| ATtiny85（Digispark） | 支持编译，需在终端手动烧录 | 暂不支持 |
| Raspberry Pi 3、4、5 与 Zero 2 W | 支持接线：连线方案、接线检查、3D 视图、组装指南与可打印外壳。它们本身就是电脑，Hardwire 不会往里面写入程序 | 暂不支持 |

目前已有超过 80 款开发板拥有独立的配置文件，详细记录了各自引脚定义与常见坑点：涵盖 Nano、XIAO、Feather 和 Nucleo 系列，NodeMCU、D1 mini 与 ESP32-CAM，以及多款带板载屏幕的开发板，如 M5Stack CoreS3、StickS3、Cardputer 与 Cardputer-Adv、LilyGO T-Display-S3、Heltec LoRa 32、Cheap Yellow Display，以及六款 Waveshare 屏幕板。

### 带板载屏幕的虚拟开发板

其中十四款板载屏幕开发板可直接在浏览器页面中开箱即用，自带屏幕与板载外设连线（无需编写 `wiring.json`）：

| 开发板 | 虚拟设备 ID | 板载屏幕 | 板载可交互部件 |
|---|---|---|---|
| **M5Stack Cardputer-Adv** | `sim:m5stack-cardputer-adv` | ST7789 240x135（SPI） | **56 键 TCA8418 I2C 键盘**（0x34，GPIO8/9，INT GPIO11；支持鼠标点击、键盘输入或 `simulate` 调用）、WS2812 RGB LED、G0 按键（不仿真 ES8311 音频与 BMI270 IMU） |
| **M5Stack Cardputer（M5StampS3）** | `sim:m5stack-cardputer` | ST7789 240x135（SPI） | **56 键 74HC138 矩阵键盘**（支持鼠标点击、键盘输入或 `simulate` 调用）、WS2812 RGB LED、G0 按键 |
| **M5Stack CoreS3** | `sim:m5stack-cores3` | ILI9342C 320x240（SPI） | FT6336U 触摸屏、AXP2101 / AW9523B 屏幕电源与复位控制 |
| **M5Stack AtomS3** | `sim:m5stack-atoms3` | GC9107 128x128（SPI） | 屏幕按键（GPIO41） |
| **LilyGO T-Display-S3** | `sim:lilygo-t-display-s3` | ST7789 320x170（8 位并口） | CST816S 触摸屏、左右按键（GPIO0、GPIO14） |
| **Heltec WiFi LoRa 32 V3** | `sim:heltec-lora32-v3` | SSD1306 128x64（I2C OLED） | 白色 LED（GPIO35）、PRG 按键（GPIO0） |
| **Waveshare ESP32-S3-Touch-AMOLED-1.75C** | `sim:waveshare-s3-amoled-1-75c` | CO5300 466x466 圆形（QSPI） | CST9217 触摸屏（0x5A，GPIO15/14，INT GPIO11，RST GPIO2）、AXP2101（0x34）、32 MB Flash、BOOT 按键（不仿真 ES8311、ES7210 与 QMI8658） |
| **Waveshare ESP32-S3-Touch-AMOLED-1.75** | `sim:waveshare-s3-amoled-1-75` | CO5300 466x466 圆形（QSPI） | CST9217 触摸屏（0x5A，GPIO15/14，INT GPIO11，RST GPIO40）、AXP2101（0x34）、TCA9554（0x20）、BOOT 按键（不仿真 ES8311、ES7210、QMI8658、PCF85063 与 microSD） |
| **Waveshare ESP32-S3-Touch-AMOLED-1.8** | `sim:waveshare-s3-amoled-1-8` | CO5300 368x448（QSPI） | CST820 触摸屏、TCA9554 / AXP2101 屏幕控制、BOOT 按键 |
| **Waveshare ESP32-S3-Touch-AMOLED-1.43** | `sim:waveshare-s3-amoled-1-43` | CO5300 466x466 圆形（QSPI） | FT3168 触摸屏、BOOT 按键 |
| **Waveshare ESP32-S3-LCD-1.85** | `sim:waveshare-s3-lcd-1-85` | ST77916 360x360 圆形（QSPI） | BOOT 按键、扬声器（I2S） |
| **Waveshare ESP32-S3-Touch-AMOLED-2.41** | `sim:waveshare-s3-amoled-2-41` | RM690B0 450x600（QSPI） | FT6336 触摸屏、TCA9554 屏幕供电、BOOT 按键 |
| **Waveshare ESP32-C6-LCD-1.47** | `sim:waveshare-c6-lcd-1-47` | ST7789 172x320（SPI） | WS2812 RGB LED、BOOT 按键 |
| **Hosyond ES3C35P** | `sim:hosyond-es3c35p` | ST77922 320x480（QSPI） | ST77922 自带触摸屏（0x55，轮询读取）、扬声器、麦克风、WS2812 RGB LED、BOOT 按键（0x18 上的 ES8311 仅应答；不仿真触摸中断、TE、电池与 SD） |

**实体硬件验证情况：** 上表中的“支持”表示 Hardwire 具备操作该开发板的能力。下面列出我们实际通电跑过的硬件，共六块开发板、五种型号，涵盖 ESP32 系列芯片的两种处理器架构：Xtensa 和 RISC-V。以上全部在 Linux 上完成，实体板在 macOS 和 Windows 上的表现还有待测试。

| 验证级别 | 开发板 | 实测内容 |
|---|---|---|
| 使用 Hardwire 实机验证 | Waveshare ESP32-S3-Touch-AMOLED-1.8、AITRIP ESP32-WROOM-32、Seeed Studio XIAO ESP32-S3（两块）、Hosyond ES3C35P 与一块 ESP32-C3 开发板 | 完整 Flash 备份读取、烧录、串口监视、复位、崩溃代码行定位、崩溃程序修复（Waveshare 与 AITRIP）、从虚拟 I2C NACK 诊断到实体板烧录的闭环验证（Waveshare），使用 `debug` 暂停、单步执行并读取内存（XIAO、Hosyond 与 ESP32-C3），以及逐字节一致地完整恢复原有固件。 |
| 虚拟环境 | 例如 Uno 和 Pico 示例 | 在模拟器中运行通过。这无法替代对真实 USB 线缆或实体传感器的测试。 |

具体配置与限制请参阅[测试详情](docs/ARCHITECTURE.md#status)，也欢迎在 [Issues](https://github.com/Keven-Crick/hardwire/issues) 告诉我你的开发板跑得怎么样。

**已有编译好的固件？** 直接把文件拖到 *Virtual Screen*（虚拟屏幕）即可运行：支持 `.hex`、`.uf2`、`.bin`，以及 Arduino 或 Pico 项目的 `.elf` 文件。刷新浏览器后，你烧录或上传的固件（包括拖到虚拟屏幕的文件）在保存的镜像仍可用时会自动保持运行（若保存的镜像已失效，会明确报错，不再静默回退到演示程序）。点击开发板上方的 *Empty board* 开关，可以在不写 `wiring.json` 的情况下隐藏默认演示外设，避免占用排针引脚。

**想添加其他芯片或开发板？** 只需新增一个 JSON 文件，详见[开发板定义](docs/ARCHITECTURE.md#boards)。

## 更多功能

### 真实电路里的那些坑

如果虚拟开发板上什么都一帆风顺，它就帮不了你应对桌上那块真板。所以它也会踩同样的坑：

- **让芯片无法启动的引脚。** 如果按键或传感器在 ESP32 启动时把 GPIO0 拉低，芯片会停在等待下载的状态，而不会运行你的程序。经典款 ESP32 在 GPIO12 为高电平时读不到 Flash，Hardwire 会指出是哪个引脚的问题。
- **缺失的上拉电阻。** 这里的 I2C 总线同样需要上拉。Hardwire 会区分三种情况：完全没有上拉、只有芯片内部的弱上拉，或者导线被某个器件拉低，并告诉你该加多大的电阻。
- **供电不足时的电机。** 电机启动时电压会下降，可能导致开发板重启。下降多少只是估算，并且会明确标注为估算值。你的直流电机究竟需要多大电流没人知道，这时它只会说明供电电压下降了。
- **电池续航**只有在连线方案写明每个部件的电流时才会计算。缺少数据时，Hardwire 会说明缺了什么，而不是编造一个数字。

### 语音通话

点击输入框里的电话按钮就能和智能体通话，可以免提，也可以按住空格键说话。填写了 OpenAI、xAI、Google 或 Qwen 的密钥后，由实时语音接听，它会把工作交给你的智能体，再把结果告诉你。没有密钥时，由 Chrome 自带的语音识别来听，并用它的语音朗读回答。你一开口打断，它就会停下来。

谁来说话、谁来干活，在设置里是两个独立的选择，因此任意语音都能搭配 14 个智能体中的任意一个。只有一个例外：实时语音还会收到对话的最后一部分，所以本机运行的模型默认只使用它自己的语音或浏览器的语音，直到你在设置里另选一个。按下电话按钮之前，按钮上就写明由谁来听。

**已经试过的**（在 Linux 上，由合成语音来说话）：使用真实密钥的 Grok Voice、Gemini Live 和 OpenAI 的 `gpt-realtime-2.1-mini`，以及不用密钥的 Chrome。**还没试过的：** 真实麦克风与真实扬声器放在一起（语音可能会听到自己）、OpenAI 通话实际使用的更大的 `gpt-realtime-2.1`、使用真实密钥的 Qwen，以及其他浏览器。

### 工作途中改变方向

智能体工作时按下回车，它会在下一步接收你的消息，并带着已经完成的工作继续下去。这适用于 API 密钥、本机模型、Claude 和 Codex；其他智能体会在本轮结束时收到。

如果等不及，点击 *Send now* 或按 Ctrl+Enter（Mac 上为 Cmd+Enter），会停止当前操作并立即发送你的消息。还在等待的消息可以撤回。正在写入开发板的内容绝不会被中途打断。

### 由智能体检查的外壳

3D 视图下方的 *Enclosure* 会围绕你的元器件生成外壳。智能体也能自己完成，还可以为连线方案里没有的东西留出位置：电池、扬声器、磁铁、开发板边缘的按键，以及背面的开孔。它会从各个方向和剖面查看外壳，并拿到一份问题清单：互相干涉的部件、插不进去的插头、与孔不匹配的螺丝、尺寸不够的打印平台。修正之后，再把 `.3mf` 或 `.stl` 文件保存到你的项目里。

外壳由打开着的 Hardwire 页面生成：在 Linux 上试过，也在一台搭载 Apple 芯片、没有安装 Node.js 的 Mac 上用 Chrome 试过。装有 Node.js 22.7 或更新版本时，不打开页面也可以，这种方式目前只在 Linux 上试过。还没有实际打印过外壳，所以请先量好你的零件。

### 流畅的游戏和动画

让它做一个游戏，智能体就会找到一份带代码的指南，可以在此基础上继续做：带弯道和坡道的赛车、迷宫、瓦片地图、精灵图、倾斜控制、按键和声音。画面分段送往屏幕，发送一段的同时绘制下一段。在一块没有连接屏幕的真实 ESP32-S3 上，240 x 240 像素时每秒可达 84 帧，368 x 448 像素时为 58.7 帧。目前还没有人在真实屏幕上看过效果。

### 无需射频的虚拟 Wi-Fi

在 ESP32、ESP32-S3 或 ESP32-C3 上，打开虚拟屏幕右下角的 *Virtual Wi-Fi / Web Page*，填入程序里的网络名称和密码并点击 *Apply*。开发板会重启并接入一个仅存在于页面内的虚拟网络，获得 IP 地址、DNS 和时间。点击 *GET :80* 可以直接预览你的固件托管的网页。如果固件自己开启热点，则选择 *SoftAP*。同时也支持 ESP-NOW，内置一个会把收到的数据原样回传的虚拟节点。页面内没有外网连接，测试时随便起个 SSID 和密码即可。

### 分享你的作品

组装指南（Build Guide）里的 *Share* 会生成一个约 2 MB 的 `.hardwire.html` 文件，像发 PDF 一样发给别人就行。双击即可在浏览器中打开：3D 视图、逐步组装、元件清单、警告，以及还没有人确认的事项都在里面。对方可以勾选已完成的步骤、导出 KiCad 原理图、打印指南；如果作品带有打印外壳，还能把外壳存下来交给切片软件。在不允许运行脚本的地方，例如手机的文件预览，整份指南会以纯文本加一张图片的形式显示。

这个文件不加载任何外部内容，也不向外发送任何数据。你的库存、对话和文件夹名称都不会写进去。只有在你勾选之后，程序才会放进文件，并且会先去掉看起来像密码、密钥或 Wi-Fi 名称的内容。Hardwire 无法识别所有情况，所以分享前请自己再看一遍。

想接着做别人发来的作品，把文件拖到 *3D Wiring* 上即可。Hardwire 只读取其中的数据，绝不运行里面的任何内容，并会自己重新检查一遍电路。随文件附带的程序会放进项目里的一个新文件夹。那是别人写的代码，写入开发板之前请先读一遍。

### KiCad 与 LTspice

把 KiCad 的 `.kicad_sch`、LTspice 的 `.asc` 或 SPICE 网表拖到 *3D Wiring* 上，Hardwire 会把电路逐孔摆到面包板上，再从摆好的面包板反推出实际的连接关系，与你的原理图逐个网络比对。随后它会检查电路本身，并列出文件里没有写明的内容，例如它不认识的符号的引脚。整个过程无需智能体，也不使用 AI。照片或手绘图则交给智能体，由它先读成网表。遇到会影响电路却看不清的地方，它会先问你，在你回答之前，方案只标为草稿（Draft）。它仍可能读错，请把它列出的清单与原图核对。

在组装指南（Build Guide）中点击 *Export KiCad*，可以把你的连线方案保存为 KiCad 8 或 9 原理图，或导出网表。这是设计自制 PCB 的起点，而非可直接投板的成品，动手前请先阅读 [docs/KICAD.md](docs/KICAD.md) 中的核对要点。

## 本地优先与安全

- **仅限本机访问。** Hardwire 默认只监听 `127.0.0.1`，其他电脑和其他网页均无法访问；唯一的例外需由你自己开启：[`hardwire mcp --http --host`](docs/MCP.md#boards-on-another-computer)，且必须先提供你自己的令牌才会启动。你的 API 密钥保存在仅本人可读的文件中，各 CLI 的登录凭证继续留在它们各自的程序里。
- **不可逆操作必先询问。** Hardwire 自带的整片擦除（erase）和熔丝烧写（fuses）每次都会先向你确认。不过具备终端权限的智能体仍可能在其自身权限模式下直接调用烧录工具，且常规编译、烧录和复位不会弹窗确认，因此请拔掉你不想误刷的重要开发板。
- **智能体沿用各自的权限机制。** 智能体会在你指定的项目目录中启动，但该目录并非沙箱隔离墙：哪些操作可以免确认执行，取决于该智能体自身的权限模式（页面上会标明）。例如 Grok Build 每一步都会询问，直到你点击 *always allow*。编译过程会以你的用户权限运行项目构建脚本。
- **发进对话的内容会提交给所选智能体的服务商**（包括收据与照片），部分免费档位可能会用于模型训练。使用本机模型时所有数据均不离开你的电脑；直接拖进硬件浏览器的文件同样只在本地解析。
- **外部联网由你掌控。** 器件配图、尺寸、数据手册与 CAD 查询会向少量元器件商城、维基百科和 GitHub 发送器件名称，并按地址打开商品页、数据手册、图片以及 GitHub 上的文件；Hardwire 每天还会向 GitHub 查询一次最新版本号。这两项都可以在 Settings 中关闭，且在你主动点击更新按钮前不会安装任何内容。
- **麦克风**仅在你手动打开开关时或通话期间才处于开启状态。按下电话按钮之前，按钮上就写明由谁来听：某个服务商、你自己的服务器，或你的浏览器（Chrome 和 Edge 会把语音发送给各自的厂商）。实时语音还会收到对话的最后一部分。如果你的智能体是本机运行的模型，只有在设置里选择了某个服务商的语音之后，该服务商才会收到这些内容。
- **摄像头**仅在你为“Check my build”拍照时才处于开启状态；只有在你发送消息后，照片才会交给智能体的服务商。

更多安全机制详见[安全防护说明](docs/ARCHITECTURE.md#protections)。

## 致谢

- **第三方代码：** 详见 [THIRD_PARTY.md](hardwire/static/THIRD_PARTY.md)，包括 Uri Shaked 的 avr8js、Uri Shaked 与 c1570 的 rp2350js，以及 three.js。
- **硬件浏览器演示图中的缩略照片：** 开发板合集摄自 [Kleinesfilmröllchen](https://commons.wikimedia.org/wiki/File:Microcontroller_collection.jpg)（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)），USB-C 线缆摄自 [Fructibus](https://commons.wikimedia.org/wiki/File:USB-C_cable_2017_A.jpg)（[CC0](https://creativecommons.org/publicdomain/zero/1.0/)）。
- **社区反馈与小车部件测试：** 感谢 [@r_davidjones](https://x.com/r_davidjones) 发现虚拟 ESP32-C3 多通道 20 kHz PWM 在逻辑分析仪中的频偏与占空比问题，促成 ESP32-C3 SuperMini、DRV8833、N20 直流电机与 TP4056 小车元器件支持（虚拟电机与驱动模型仿真 H 桥真值表、快/慢衰减 PWM 调速、正反转、刹车、滑行与 nSLEEP，不仿真反电动势、堵转电流、机械惯量或过温关断），并提出刷新保持固件、`logic` 工具导出 `.vcd` 原始边沿以及 *Empty board* 空板模式开关的建议。
- **发布宣传片与配图说明：** [docs/FILM.md](docs/FILM.md)。

## 许可证

采用 [MIT](LICENSE) 许可证，Copyright (c) 2026 [Keven Crick](https://kevencrick.com)。

Hardwire 是我的个人项目，并非我雇主或文中提及任何其他公司的产品。所有商标与名称均归其各自所有者所有。
